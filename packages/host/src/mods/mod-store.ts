import type {
  ModFollows,
  ModGroup,
  ModSettingValue,
} from '@n8n-werk/protocol/host-api/mods';

import type {DocumentStore} from '../data/storage';
import type {SecretCipher} from '../env';

const MODS_DOC = 'mods.json';
const SECRETS_DOC = 'mod-secrets.json';

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export const DEFAULT_GROUP_ID = 'general';

export const DEFAULT_MOD_GROUPS: readonly ModGroup[] = [
  {id: 'general', name: 'General'},
  {id: 'notifications', name: 'Notifications'},
  {id: 'workspace', name: 'Workspace'},
  {id: 'appearance', name: 'Appearance'},
];

/** Where a mod was installed from, to find what is newer and to tell the user's own changes from the author's. */
export interface StoredModSource {
  url: string;
  name: string;
  path?: string;
  follows: ModFollows;
  ref: string;
  chosen: boolean;
  commit: string;
  /** Names all files as they were installed (`hashModFiles`). */
  filesHash: string;
  /** Their paths, to know which files in the folder the mod made itself. */
  files: string[];
  /** Names the code as it was installed (`ModContents.hash`). */
  codeHash: string;
  checkedAt?: string;
  update?: {follows: ModFollows; ref: string; commit: string};
}

export interface StoredModRecord {
  enabled: boolean;
  /** Workspace IDs where this mod is enabled; absent means all workspaces. */
  enabledWorkspaces?: string[];
  approved: boolean;
  /** Folder path that was approved (required for workspace-scoped mods so deleting a user mod never auto-approves a shadowing workspace mod). */
  approvedPath?: string;
  /** Names what was in the mod's folder when it was approved (`ModContents.hash`); anything else is asked about. */
  approvedHash?: string;
  /** What a person agreed the mod may ask for (`modAsks`). Absent from before this was kept. */
  agreedAsks?: string[];
  /** The window script a person approved (`WindowScript.hash`). */
  approvedWindow?: string;
  source?: StoredModSource;
  groupId?: string;
  /** Lucide icon name the user picked, overriding the manifest's icon. */
  icon?: string;
  /** Name the user gave the mod, overriding the manifest's name on this machine. */
  name?: string;
  /** The user's own titles and icons for the mod's panels and rail pages, by `panel:<id>` or `rail:<id>`. */
  slots?: Record<string, {title?: string; icon?: string; hidden?: boolean}>;
  storage?: Record<string, unknown>;
  /** What the mod's window script saved, apart from its host's. */
  windowStorage?: Record<string, unknown>;
  /** Isolated per-workspace storage buckets, keyed by workspace ID. */
  workspaceStorage?: Record<string, Record<string, unknown>>;
  settings?: Record<string, ModSettingValue>;
  /** Per-workspace setting overrides, keyed by workspace ID then setting key. */
  workspaceSettings?: Record<string, Record<string, ModSettingValue>>;
  /** Host-controlled thread ownership metadata (never writable through ctx.storage). */
  ownedThreads?: Record<
    string,
    {groupKey?: string; mcpServers?: string[]; systemPrompt?: string}
  >;
}

export interface LinkedFolder {
  path: string;
  /** The mod's id when it was last read, to know whose it is while the folder is gone. */
  id: string;
}

interface StoredModsDoc {
  paused: boolean;
  /** The user's own mods that were there when the app began to ask about those are taken in; others wait. */
  asksAboutOwn?: boolean;
  /** Folders elsewhere that hold one mod each, which run from there. */
  linkedFolders?: LinkedFolder[];
  groups: ModGroup[];
  mods: Record<string, StoredModRecord>;
}

type StoredSecretsDoc = Record<string, Record<string, string>>;

function slugifyGroup(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);

  return slug || 'group';
}

function defaultDoc(): StoredModsDoc {
  return {
    paused: false,
    groups: DEFAULT_MOD_GROUPS.map(g => ({...g})),
    mods: {},
  };
}

/**
 * Persists mod enable/approval/group/storage state in `mods.json` and encrypted per-mod secrets in
 * `mod-secrets.json`, keeping secret values isolated from the main settings document.
 */
export class ModStore {
  private doc: StoredModsDoc;
  private secrets: StoredSecretsDoc;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private dirty = false;
  private secretsDirty = false;
  private writeChain: Promise<void> = Promise.resolve();

  private constructor(
    private readonly documents: DocumentStore,
    private readonly cipher: SecretCipher,
    doc: StoredModsDoc,
    secrets: StoredSecretsDoc,
  ) {
    this.doc = doc;
    this.secrets = secrets;
  }

  static async open(
    documents: DocumentStore,
    cipher: SecretCipher,
  ): Promise<ModStore> {
    const [rawDoc, rawSecrets] = await Promise.all([
      documents.read(MODS_DOC),
      documents.read(SECRETS_DOC),
    ]);

    let doc = defaultDoc();

    if (rawDoc) {
      try {
        const parsed = JSON.parse(rawDoc) as Partial<StoredModsDoc>;
        const groups =
          Array.isArray(parsed.groups) && parsed.groups.length > 0
            ? parsed.groups.filter(
                (g): g is ModGroup =>
                  Boolean(g) &&
                  typeof g.id === 'string' &&
                  typeof g.name === 'string',
              )
            : DEFAULT_MOD_GROUPS.map(g => ({...g}));

        if (!groups.some(g => g.id === DEFAULT_GROUP_ID)) {
          groups.unshift({id: DEFAULT_GROUP_ID, name: 'General'});
        }

        const rawMods = isPlainRecord(parsed.mods) ? parsed.mods : {};
        const mods: Record<string, StoredModRecord> = {};

        for (const [modId, rawRec] of Object.entries(rawMods)) {
          if (FORBIDDEN_KEYS.has(modId) || !isPlainRecord(rawRec)) {
            continue;
          }

          const cleaned: StoredModRecord = {
            ...(rawRec as unknown as StoredModRecord),
          };

          if (cleaned.enabledWorkspaces !== undefined) {
            if (Array.isArray(cleaned.enabledWorkspaces)) {
              cleaned.enabledWorkspaces = [
                ...new Set(
                  cleaned.enabledWorkspaces
                    .filter((id): id is string => typeof id === 'string')
                    .map(id => id.trim())
                    .filter(Boolean),
                ),
              ];
            } else {
              delete cleaned.enabledWorkspaces;
            }
          }

          if (cleaned.workspaceSettings !== undefined) {
            if (isPlainRecord(cleaned.workspaceSettings)) {
              const sanitized: Record<
                string,
                Record<string, ModSettingValue>
              > = {};

              for (const [wsId, bucket] of Object.entries(
                cleaned.workspaceSettings,
              )) {
                if (FORBIDDEN_KEYS.has(wsId) || !isPlainRecord(bucket))
                  continue;
                sanitized[wsId] = {
                  ...(bucket as Record<string, ModSettingValue>),
                };
              }

              if (Object.keys(sanitized).length > 0) {
                cleaned.workspaceSettings = sanitized;
              } else {
                delete cleaned.workspaceSettings;
              }
            } else {
              delete cleaned.workspaceSettings;
            }
          }

          if (cleaned.workspaceStorage !== undefined) {
            if (isPlainRecord(cleaned.workspaceStorage)) {
              const sanitized: Record<string, Record<string, unknown>> = {};

              for (const [wsId, bucket] of Object.entries(
                cleaned.workspaceStorage,
              )) {
                if (FORBIDDEN_KEYS.has(wsId) || !isPlainRecord(bucket))
                  continue;
                sanitized[wsId] = {...bucket};
              }

              if (Object.keys(sanitized).length > 0) {
                cleaned.workspaceStorage = sanitized;
              } else {
                delete cleaned.workspaceStorage;
              }
            } else {
              delete cleaned.workspaceStorage;
            }
          }

          mods[modId] = cleaned;
        }

        doc = {
          paused: Boolean(parsed.paused),
          asksAboutOwn: parsed.asksAboutOwn === true,
          ...(Array.isArray(parsed.linkedFolders)
            ? {
                linkedFolders: parsed.linkedFolders.filter(
                  folder =>
                    typeof folder?.path === 'string' &&
                    typeof folder.id === 'string',
                ),
              }
            : {}),
          groups,
          mods,
        };
      } catch {
        await documents.setAside(MODS_DOC, 'unreadable');
      }
    }

    let secrets: StoredSecretsDoc = {};

    if (rawSecrets) {
      try {
        const parsed = JSON.parse(rawSecrets) as StoredSecretsDoc;
        if (parsed && typeof parsed === 'object') secrets = parsed;
      } catch {
        await documents.setAside(SECRETS_DOC, 'unreadable');
      }
    }

    return new ModStore(documents, cipher, doc, secrets);
  }

  get paused(): boolean {
    return this.doc.paused;
  }

  get asksAboutOwn(): boolean {
    return this.doc.asksAboutOwn === true;
  }

  askAboutOwn(): void {
    if (this.doc.asksAboutOwn) return;
    this.doc.asksAboutOwn = true;
    this.scheduleSave();
  }

  get linkedFolders(): readonly LinkedFolder[] {
    return this.doc.linkedFolders ?? [];
  }

  /** Keeps a folder that is linked, and whose mod is in it now. */
  linkFolder(path: string, id: string): void {
    const known = this.linkedFolders.find(folder => folder.path === path);
    if (known?.id === id) return;
    this.doc.linkedFolders = known
      ? this.linkedFolders.map(folder =>
          folder === known ? {path, id} : folder,
        )
      : [...this.linkedFolders, {path, id}];

    this.scheduleSave();
  }

  unlinkFolder(path: string): void {
    this.doc.linkedFolders = this.linkedFolders.filter(
      folder => folder.path !== path,
    );

    this.scheduleSave();
  }

  setPaused(paused: boolean): void {
    if (this.doc.paused === paused) return;
    this.doc.paused = paused;
    this.scheduleSave();
  }

  get groups(): ModGroup[] {
    return this.doc.groups.map(g => ({...g}));
  }

  ensureGroup(nameOrId: string): string {
    const trimmed = nameOrId.trim();
    if (!trimmed) return DEFAULT_GROUP_ID;

    const existing = this.doc.groups.find(
      g =>
        g.id === trimmed ||
        g.id === slugifyGroup(trimmed) ||
        g.name.toLowerCase() === trimmed.toLowerCase(),
    );

    if (existing) return existing.id;

    return this.createGroup(trimmed).id;
  }

  createGroup(name: string): ModGroup {
    const clean = name.trim();
    if (!clean) throw new Error('Group name cannot be empty.');

    if (
      this.doc.groups.some(g => g.name.toLowerCase() === clean.toLowerCase())
    ) {
      throw new Error(`A group named "${clean}" already exists.`);
    }

    const base = slugifyGroup(clean);
    let id = base;
    let n = 2;
    while (this.doc.groups.some(g => g.id === id)) id = `${base}-${n++}`;

    const group: ModGroup = {id, name: clean};
    this.doc.groups.push(group);
    this.scheduleSave();

    return {...group};
  }

  renameGroup(id: string, name: string): void {
    const group = this.doc.groups.find(g => g.id === id);
    if (!group) throw new Error('Mod group not found.');
    group.name = name.trim();
    this.scheduleSave();
  }

  deleteGroup(id: string): void {
    if (id === DEFAULT_GROUP_ID) {
      throw new Error('The General group cannot be deleted.');
    }

    const index = this.doc.groups.findIndex(g => g.id === id);
    if (index === -1) return;
    this.doc.groups.splice(index, 1);

    for (const rec of Object.values(this.doc.mods)) {
      if (rec.groupId === id) rec.groupId = DEFAULT_GROUP_ID;
    }

    this.scheduleSave();
  }

  record(modId: string): StoredModRecord | undefined {
    return this.doc.mods[modId];
  }

  ensureRecord(
    modId: string,
    defaults: Pick<
      StoredModRecord,
      'enabled' | 'approved' | 'agreedAsks' | 'groupId'
    >,
  ): StoredModRecord {
    const existing = this.doc.mods[modId];
    if (existing) return existing;

    const created: StoredModRecord = {
      enabled: defaults.enabled,
      approved: defaults.approved,
      ...(defaults.agreedAsks ? {agreedAsks: defaults.agreedAsks} : {}),
      groupId: defaults.groupId,
    };

    this.doc.mods[modId] = created;
    this.scheduleSave();

    return created;
  }

  updateRecord(
    modId: string,
    patch: Partial<StoredModRecord>,
  ): StoredModRecord {
    const current = this.doc.mods[modId] ?? {
      enabled: false,
      approved: false,
      groupId: DEFAULT_GROUP_ID,
    };

    const next: StoredModRecord = {...current, ...patch};
    this.doc.mods[modId] = next;
    this.scheduleSave();

    return next;
  }

  removeMod(modId: string): void {
    delete this.doc.mods[modId];
    this.dirty = true;

    if (this.secrets[modId]) {
      delete this.secrets[modId];
      this.secretsDirty = true;
    }

    this.scheduleSave();
  }

  getStorageValue<T = unknown>(modId: string, key: string): T | undefined {
    return this.doc.mods[modId]?.storage?.[key] as T | undefined;
  }

  setStorageValue(modId: string, key: string, value: unknown): void {
    const rec = this.doc.mods[modId];
    if (!rec) return;
    rec.storage ??= {};
    rec.storage[key] = value;
    this.scheduleSave();
  }

  deleteStorageValue(modId: string, key: string): void {
    const rec = this.doc.mods[modId];
    if (!rec?.storage || !(key in rec.storage)) return;
    delete rec.storage[key];
    this.scheduleSave();
  }

  windowStorage(modId: string): Record<string, unknown> {
    return {...this.doc.mods[modId]?.windowStorage};
  }

  /** Saves a value a mod's window script stored; undefined deletes it. */
  setWindowStorage(modId: string, key: string, value: unknown): void {
    const rec = this.doc.mods[modId];
    if (!rec || FORBIDDEN_KEYS.has(key)) return;
    const next = {...rec.windowStorage};
    if (value === undefined) delete next[key];
    else next[key] = value;
    rec.windowStorage = next;
    this.scheduleSave();
  }

  getOwnedThreads(
    modId: string,
  ): Record<
    string,
    {groupKey?: string; mcpServers?: string[]; systemPrompt?: string}
  > {
    return {...this.doc.mods[modId]?.ownedThreads};
  }

  setOwnedThread(
    modId: string,
    threadId: string,
    meta: {groupKey?: string; mcpServers?: string[]; systemPrompt?: string},
  ): void {
    const current = this.doc.mods[modId]?.ownedThreads;
    this.updateRecord(modId, {
      ownedThreads: {...current, [threadId]: meta},
    });
  }

  allStorage(modId: string): Record<string, unknown> {
    return {...this.doc.mods[modId]?.storage};
  }

  getWorkspaceStorageValue<T = unknown>(
    modId: string,
    workspaceId: string,
    key: string,
  ): T | undefined {
    if (FORBIDDEN_KEYS.has(workspaceId) || FORBIDDEN_KEYS.has(key)) {
      return undefined;
    }

    const byWs = this.doc.mods[modId]?.workspaceStorage;
    if (!byWs || !Object.hasOwn(byWs, workspaceId)) return undefined;
    const bucket = byWs[workspaceId];
    if (!bucket || !Object.hasOwn(bucket, key)) return undefined;

    return bucket[key] as T | undefined;
  }

  setWorkspaceStorageValue(
    modId: string,
    workspaceId: string,
    key: string,
    value: unknown,
  ): void {
    if (FORBIDDEN_KEYS.has(workspaceId) || FORBIDDEN_KEYS.has(key)) return;
    const rec = (this.doc.mods[modId] ??= {
      enabled: false,
      approved: false,
      groupId: DEFAULT_GROUP_ID,
    });

    const byWs = (rec.workspaceStorage ??= {});
    if (!Object.hasOwn(byWs, workspaceId)) byWs[workspaceId] = {};
    const bucket = byWs[workspaceId]!;
    bucket[key] = value;
    this.scheduleSave();
  }

  deleteWorkspaceStorageValue(
    modId: string,
    workspaceId: string,
    key: string,
  ): void {
    if (FORBIDDEN_KEYS.has(workspaceId) || FORBIDDEN_KEYS.has(key)) return;
    const rec = this.doc.mods[modId];
    const byWs = rec?.workspaceStorage;
    if (!byWs || !Object.hasOwn(byWs, workspaceId)) return;
    const bucket = byWs[workspaceId];
    if (!bucket || !Object.hasOwn(bucket, key)) return;
    delete bucket[key];

    if (Object.keys(bucket).length === 0) {
      delete byWs[workspaceId];

      if (Object.keys(byWs).length === 0) {
        delete rec.workspaceStorage;
      }
    }

    this.scheduleSave();
  }

  allWorkspaceStorage(
    modId: string,
    workspaceId: string,
  ): Record<string, unknown> {
    if (FORBIDDEN_KEYS.has(workspaceId)) return {};
    const byWs = this.doc.mods[modId]?.workspaceStorage;
    if (!byWs || !Object.hasOwn(byWs, workspaceId)) return {};

    return {...byWs[workspaceId]};
  }

  setEnabledWorkspaces(modId: string, workspaceIds: string[] | null): void {
    const current = this.doc.mods[modId] ?? {
      enabled: false,
      approved: false,
      groupId: DEFAULT_GROUP_ID,
    };

    const next: StoredModRecord = {...current};

    if (workspaceIds === null) {
      delete next.enabledWorkspaces;
    } else {
      next.enabledWorkspaces = [...workspaceIds];
    }

    this.doc.mods[modId] = next;
    this.scheduleSave();
  }

  getSetting(modId: string, key: string): ModSettingValue | undefined {
    return this.doc.mods[modId]?.settings?.[key];
  }

  hasSetting(modId: string, key: string): boolean {
    const bucket = this.doc.mods[modId]?.settings;

    return Boolean(bucket && Object.hasOwn(bucket, key));
  }

  allSettings(modId: string): Record<string, ModSettingValue> {
    return {...this.doc.mods[modId]?.settings};
  }

  setSettings(
    modId: string,
    values: Record<string, ModSettingValue | null>,
  ): void {
    const rec = (this.doc.mods[modId] ??= {
      enabled: false,
      approved: false,
      groupId: DEFAULT_GROUP_ID,
    });

    const bucket = (rec.settings ??= {});

    for (const [key, value] of Object.entries(values)) {
      if (value === null) {
        delete bucket[key];
      } else {
        bucket[key] = value;
      }
    }

    if (Object.keys(bucket).length === 0) {
      delete rec.settings;
    }

    this.scheduleSave();
  }

  getWorkspaceSetting(
    modId: string,
    workspaceId: string,
    key: string,
  ): ModSettingValue | undefined {
    if (FORBIDDEN_KEYS.has(workspaceId) || FORBIDDEN_KEYS.has(key)) {
      return undefined;
    }

    const byWs = this.doc.mods[modId]?.workspaceSettings;
    if (!byWs || !Object.hasOwn(byWs, workspaceId)) return undefined;
    const bucket = byWs[workspaceId];
    if (!bucket || !Object.hasOwn(bucket, key)) return undefined;

    return bucket[key];
  }

  hasWorkspaceSetting(
    modId: string,
    workspaceId: string,
    key: string,
  ): boolean {
    if (FORBIDDEN_KEYS.has(workspaceId) || FORBIDDEN_KEYS.has(key)) {
      return false;
    }

    const byWs = this.doc.mods[modId]?.workspaceSettings;
    if (!byWs || !Object.hasOwn(byWs, workspaceId)) return false;
    const bucket = byWs[workspaceId];

    return Boolean(bucket && Object.hasOwn(bucket, key));
  }

  /** Removes a deleted workspace ID from all mods' enablement, settings overrides, and storage buckets. */
  pruneWorkspace(workspaceId: string): {
    changed: boolean;
    affectedEnablementModIds: string[];
  } {
    let changed = false;
    const affectedEnablementModIds: string[] = [];

    for (const [modId, rec] of Object.entries(this.doc.mods)) {
      if (rec.enabledWorkspaces?.includes(workspaceId)) {
        rec.enabledWorkspaces = rec.enabledWorkspaces.filter(
          id => id !== workspaceId,
        );

        affectedEnablementModIds.push(modId);
        changed = true;
      }

      if (
        rec.workspaceSettings &&
        Object.hasOwn(rec.workspaceSettings, workspaceId)
      ) {
        delete rec.workspaceSettings[workspaceId];

        if (Object.keys(rec.workspaceSettings).length === 0) {
          delete rec.workspaceSettings;
        }

        changed = true;
      }

      if (
        rec.workspaceStorage &&
        Object.hasOwn(rec.workspaceStorage, workspaceId)
      ) {
        delete rec.workspaceStorage[workspaceId];

        if (Object.keys(rec.workspaceStorage).length === 0) {
          delete rec.workspaceStorage;
        }

        changed = true;
      }
    }

    if (changed) this.scheduleSave();

    return {changed, affectedEnablementModIds};
  }

  allWorkspaceSettingOverrides(
    modId: string,
  ): Record<string, Record<string, ModSettingValue>> | undefined {
    const raw = this.doc.mods[modId]?.workspaceSettings;
    if (!raw) return undefined;

    const out: Record<string, Record<string, ModSettingValue>> = {};

    for (const [wsId, bucket] of Object.entries(raw)) {
      if (Object.keys(bucket).length > 0) {
        out[wsId] = {...bucket};
      }
    }

    return Object.keys(out).length > 0 ? out : undefined;
  }

  setWorkspaceSettings(
    modId: string,
    workspaceId: string,
    values: Record<string, ModSettingValue | null>,
  ): void {
    if (FORBIDDEN_KEYS.has(workspaceId)) return;
    const rec = (this.doc.mods[modId] ??= {
      enabled: false,
      approved: false,
      groupId: DEFAULT_GROUP_ID,
    });

    const byWs = (rec.workspaceSettings ??= {});
    if (!Object.hasOwn(byWs, workspaceId)) byWs[workspaceId] = {};
    const bucket = byWs[workspaceId]!;

    for (const [key, value] of Object.entries(values)) {
      if (FORBIDDEN_KEYS.has(key)) continue;

      if (value === null) {
        delete bucket[key];
      } else {
        bucket[key] = value;
      }
    }

    if (Object.keys(bucket).length === 0) {
      delete byWs[workspaceId];

      if (Object.keys(byWs).length === 0) {
        delete rec.workspaceSettings;
      }
    }

    this.scheduleSave();
  }

  getSecret(modId: string, key: string): string | undefined {
    const raw = this.secrets[modId]?.[key];
    if (!raw) return undefined;

    return this.cipher.decrypt(raw);
  }

  hasSecret(modId: string, key: string): boolean {
    const val = this.getSecret(modId, key);

    return typeof val === 'string' && val.length > 0;
  }

  setSecrets(modId: string, values: Record<string, string>): void {
    const bucket = (this.secrets[modId] ??= {});

    for (const [key, value] of Object.entries(values)) {
      if (value === '') {
        delete bucket[key];
      } else {
        bucket[key] = this.cipher.encrypt(value);
      }
    }

    if (Object.keys(bucket).length === 0) {
      delete this.secrets[modId];
    }

    this.secretsDirty = true;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      void this.flush();
    }, 50);
  }

  flush(): Promise<void> {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = undefined;
    }

    const writeDoc = this.dirty;
    const writeSecrets = this.secretsDirty;
    if (!writeDoc && !writeSecrets) return this.writeChain;

    this.dirty = false;
    this.secretsDirty = false;

    const docText = writeDoc ? JSON.stringify(this.doc, null, 2) : undefined;
    const secretsText = writeSecrets
      ? JSON.stringify(this.secrets, null, 2)
      : undefined;

    this.writeChain = this.writeChain
      .then(async () => {
        if (docText !== undefined) {
          await this.documents.write(MODS_DOC, docText);
        }

        if (secretsText !== undefined) {
          await this.documents.write(SECRETS_DOC, secretsText);
        }
      })
      .catch(err => {
        if (writeDoc) this.dirty = true;
        if (writeSecrets) this.secretsDirty = true;
        console.error('[mods] failed to persist mod store:', err);
      });

    return this.writeChain;
  }
}
