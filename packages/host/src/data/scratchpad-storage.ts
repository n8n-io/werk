import {randomUUID} from 'node:crypto';

import {
  defaultPadKind,
  defaultPadTitle,
  MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS,
  MAX_SCRATCHPAD_ENTRY_DATA_CHARS,
  MAX_SCRATCHPAD_READ_LIMIT,
  MAX_SCRATCHPAD_TTL_MS,
  type ScratchpadAppendEntryInput,
  type ScratchpadEntry,
  type ScratchpadPad,
  type ScratchpadReadQuery,
  type ScratchpadUpsertEntryInput,
  type ScratchpadUpsertPadInput,
  WELL_KNOWN_PADS,
} from '@n8n-loop/protocol';

import type {DocumentStore} from './storage';

/** Raised when an upsert's `expectedVersion` does not match the stored entry's version. */
export class ScratchpadConflictError extends Error {
  readonly code = 'SCRATCHPAD_VERSION_CONFLICT';
  readonly padId: string;
  readonly key: string;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(
    padId: string,
    key: string,
    expectedVersion: number,
    actualVersion: number,
  ) {
    super(
      actualVersion === 0
        ? `Version conflict for "${padId}/${key}": expected version ${expectedVersion}, but entry does not exist (version 0).`
        : `Version conflict for "${padId}/${key}": expected version ${expectedVersion}, but current version is ${actualVersion}.`,
    );

    this.name = 'ScratchpadConflictError';
    this.padId = padId;
    this.key = key;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export interface ScratchpadSnapshot {
  pads: ScratchpadPad[];
  entries: ScratchpadEntry[];
}

/**
 * Storage contract for shared scratchpads / ledgers.
 * Implemented by `PgScratchpadStorage` (Postgres/PGlite tables), `DocumentScratchpadStorage` (file backend),
 * and `MemoryScratchpadStorage` (in-memory tests).
 */
export interface ScratchpadStorage {
  listPads(now?: number): Promise<ScratchpadPad[]>;
  getPad(id: string, now?: number): Promise<ScratchpadPad | null>;
  upsertPad(
    input: ScratchpadUpsertPadInput,
    now?: number,
  ): Promise<ScratchpadPad>;
  deletePad(id: string): Promise<boolean>;
  readEntries(
    query: ScratchpadReadQuery,
    now?: number,
  ): Promise<ScratchpadEntry[]>;
  upsertEntry(
    input: ScratchpadUpsertEntryInput,
    now?: number,
  ): Promise<ScratchpadEntry>;
  appendEntry(
    input: ScratchpadAppendEntryInput,
    now?: number,
  ): Promise<ScratchpadEntry>;
  deleteEntry(padId: string, keyOrId: string): Promise<boolean>;
  pruneExpired(now?: number): Promise<number>;
  snapshot(now?: number): Promise<ScratchpadSnapshot>;
  restore(data: ScratchpadSnapshot): Promise<void>;
}

/** Validates a scratchpad TTL in milliseconds (must be > 0 and <= 7 days). */
export function assertValidScratchpadTtl(ttlMs: number): number {
  if (!Number.isInteger(ttlMs) || ttlMs <= 0) {
    throw new Error(
      'Scratchpad TTL must be a positive integer in milliseconds.',
    );
  }

  if (ttlMs > MAX_SCRATCHPAD_TTL_MS) {
    throw new Error(
      `Scratchpad TTL cannot exceed 7 days (${MAX_SCRATCHPAD_TTL_MS} ms).`,
    );
  }

  return ttlMs;
}

/** Validates entry `content` and serialized `data` sizes against the 16,000-character limits. */
export function assertValidScratchpadPayload(
  content: string | undefined,
  data: Record<string, unknown> | null | undefined,
): void {
  if (content?.includes('\0'))
    throw new Error('Entry content cannot contain NUL.');

  if (
    content !== undefined &&
    content.length > MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS
  ) {
    throw new Error(
      `Entry content is ${content.length.toLocaleString('en-US')} characters, exceeding the ${MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS.toLocaleString('en-US')}-character limit.`,
    );
  }

  if (data !== undefined && data !== null) {
    const serializedLen = JSON.stringify(data).length;

    if (serializedLen > MAX_SCRATCHPAD_ENTRY_DATA_CHARS) {
      throw new Error(
        `Entry structured data JSON is ${serializedLen.toLocaleString('en-US')} characters, exceeding the ${MAX_SCRATCHPAD_ENTRY_DATA_CHARS.toLocaleString('en-US')}-character limit.`,
      );
    }
  }
}

/** Builds a collision-free timestamped key for `appendEntry`. */
export function makeAppendKey(now: number, keyPrefix?: string): string {
  const stamp = new Date(now).toISOString();
  const suffix = randomUUID().slice(0, 8);
  const prefix = keyPrefix?.trim();

  return prefix ? `${prefix}:${stamp}-${suffix}` : `${stamp}-${suffix}`;
}

/** Resolves default pad metadata when auto-creating a pad on first write. */
export function padDefaults(input: {
  id: string;
  title?: string;
  description?: string;
  kind?: ScratchpadPad['kind'];
  ttlMs?: number;
}): {
  title: string;
  description: string;
  kind: ScratchpadPad['kind'];
  ttlMs: number;
} {
  const known = WELL_KNOWN_PADS[input.id];
  const ttlMs =
    input.ttlMs !== undefined
      ? assertValidScratchpadTtl(input.ttlMs)
      : MAX_SCRATCHPAD_TTL_MS;

  return {
    title: input.title ?? known?.title ?? defaultPadTitle(input.id),
    description: input.description ?? known?.description ?? '',
    kind: input.kind ?? known?.kind ?? defaultPadKind(input.id),
    ttlMs,
  };
}

/** Case-insensitive substring match across an entry's key, content, structured data, and author. */
function entryMatchesSearch(entry: ScratchpadEntry, search: string): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  if (entry.key.toLowerCase().includes(needle)) return true;
  if (entry.content.toLowerCase().includes(needle)) return true;
  if (entry.createdBy.toLowerCase().includes(needle)) return true;
  if (entry.updatedBy.toLowerCase().includes(needle)) return true;
  if (entry.data && JSON.stringify(entry.data).toLowerCase().includes(needle))
    return true;

  return false;
}

function cloneEntry(e: ScratchpadEntry): ScratchpadEntry {
  return {
    ...e,
    data: e.data
      ? (JSON.parse(JSON.stringify(e.data)) as Record<string, unknown>)
      : null,
  };
}

type StoredPad = Omit<ScratchpadPad, 'entryCount'>;

interface PersistedScratchpadFile {
  v: 1;
  pads: StoredPad[];
  entries: ScratchpadEntry[];
}

/**
 * Parses a legacy `scratchpad.json` document into a normalized `ScratchpadSnapshot`.
 * Fills in missing `ttlMs` / `expiresAt` fields and synthesizes parent pads for any orphan entries
 * so restoring into Postgres satisfies foreign-key constraints.
 */
export function parseLegacyScratchpadJson(
  text: string,
): ScratchpadSnapshot | null {
  let parsed: Partial<PersistedScratchpadFile>;

  try {
    parsed = JSON.parse(text) as Partial<PersistedScratchpadFile>;
  } catch {
    return null;
  }

  if (
    !parsed ||
    (!Array.isArray(parsed.pads) && !Array.isArray(parsed.entries))
  )
    return null;

  return normalizeSnapshot(parsed);
}

export function normalizeSnapshot(
  parsed: Partial<PersistedScratchpadFile>,
): ScratchpadSnapshot {
  const padMap = new Map<string, ScratchpadPad>();
  const rawPads = Array.isArray(parsed.pads) ? parsed.pads : [];
  const rawEntries = Array.isArray(parsed.entries) ? parsed.entries : [];

  for (const p of rawPads) {
    if (!p || typeof p.id !== 'string' || !p.id) continue;
    const ttlMs =
      Number.isInteger(p.ttlMs) &&
      p.ttlMs > 0 &&
      p.ttlMs <= MAX_SCRATCHPAD_TTL_MS
        ? p.ttlMs
        : MAX_SCRATCHPAD_TTL_MS;

    const defaults = padDefaults({
      id: p.id,
      title: typeof p.title === 'string' && p.title ? p.title : undefined,
      description:
        typeof p.description === 'string' ? p.description : undefined,
      kind: p.kind,
      ttlMs,
    });

    const createdAt = typeof p.createdAt === 'number' ? p.createdAt : 0;
    const updatedAt = typeof p.updatedAt === 'number' ? p.updatedAt : createdAt;

    padMap.set(p.id, {
      id: p.id,
      ...defaults,
      createdAt,
      updatedAt,
      entryCount: 0,
    });
  }

  const entries: ScratchpadEntry[] = [];
  const seenKeys = new Set<string>();

  for (const e of rawEntries) {
    if (
      !e ||
      typeof e.padId !== 'string' ||
      !e.padId ||
      typeof e.key !== 'string' ||
      !e.key
    ) {
      continue;
    }

    const dedupeKey = `${e.padId}\0${e.key}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    let pad = padMap.get(e.padId);

    if (!pad) {
      const defaults = padDefaults({id: e.padId});
      const ts = typeof e.createdAt === 'number' ? e.createdAt : Date.now();
      pad = {
        id: e.padId,
        ...defaults,
        createdAt: ts,
        updatedAt: typeof e.updatedAt === 'number' ? e.updatedAt : ts,
        entryCount: 0,
      };

      padMap.set(e.padId, pad);
    }

    const createdAt =
      typeof e.createdAt === 'number' ? e.createdAt : pad.createdAt;

    const updatedAt = typeof e.updatedAt === 'number' ? e.updatedAt : createdAt;
    const expiresAt = Number.isSafeInteger(e.expiresAt)
      ? Math.min(e.expiresAt, updatedAt + MAX_SCRATCHPAD_TTL_MS)
      : updatedAt + pad.ttlMs;

    pad.entryCount++;
    entries.push(
      cloneEntry({
        id: typeof e.id === 'string' && e.id ? e.id : `sp_${randomUUID()}`,
        padId: e.padId,
        key: e.key,
        content:
          typeof e.content === 'string' ? e.content.replaceAll('\0', '�') : '',
        data:
          e.data && typeof e.data === 'object' && !Array.isArray(e.data)
            ? e.data
            : null,
        version:
          Number.isInteger(e.version) &&
          e.version >= 1 &&
          e.version < 2147483647
            ? e.version
            : 1,
        createdBy:
          typeof e.createdBy === 'string' && e.createdBy ? e.createdBy : 'user',
        updatedBy:
          typeof e.updatedBy === 'string' && e.updatedBy ? e.updatedBy : 'user',
        createdAt,
        updatedAt,
        expiresAt,
      }),
    );
  }

  return {pads: [...padMap.values()], entries};
}

/** In-memory reference implementation of `ScratchpadStorage`. */
export class MemoryScratchpadStorage implements ScratchpadStorage {
  protected readonly pads = new Map<string, StoredPad>();
  protected readonly entries = new Map<string, Map<string, ScratchpadEntry>>();

  async pruneExpired(now = Date.now()): Promise<number> {
    return this.pruneAll(now);
  }

  // Internal calls must not re-enter the document store's operation queue.
  private async pruneAll(now: number): Promise<number> {
    let removed = 0;

    for (const id of this.entries.keys())
      removed += this.prunePadExpired(id, now);

    if (removed > 0) await this.persist();

    return removed;
  }

  private prunePadExpired(padId: string, now: number): number {
    const bucket = this.entries.get(padId);
    if (!bucket) return 0;
    let removed = 0;

    for (const [key, entry] of bucket) {
      if (entry.expiresAt <= now) {
        bucket.delete(key);
        removed++;
      }
    }

    return removed;
  }

  async listPads(now = Date.now()): Promise<ScratchpadPad[]> {
    return this.collectPads(now);
  }

  private async collectPads(now: number): Promise<ScratchpadPad[]> {
    await this.pruneAll(now);

    return [...this.pads.values()]
      .map(p => ({
        ...p,
        entryCount: this.entries.get(p.id)?.size ?? 0,
      }))
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  async getPad(id: string, now = Date.now()): Promise<ScratchpadPad | null> {
    const p = this.pads.get(id);
    if (!p) return null;
    if (this.prunePadExpired(id, now) > 0) await this.persist();

    return {...p, entryCount: this.entries.get(id)?.size ?? 0};
  }

  async upsertPad(
    input: ScratchpadUpsertPadInput,
    now = Date.now(),
  ): Promise<ScratchpadPad> {
    const ttlMs =
      input.ttlMs !== undefined
        ? assertValidScratchpadTtl(input.ttlMs)
        : undefined;

    const existing = this.pads.get(input.id);

    if (existing) {
      this.prunePadExpired(input.id, now);
      const updated: StoredPad = {
        ...existing,
        title: input.title ?? existing.title,
        description: input.description ?? existing.description,
        kind: input.kind ?? existing.kind,
        ttlMs: ttlMs ?? existing.ttlMs,
        updatedAt: Math.max(existing.updatedAt, now),
      };

      this.pads.set(input.id, updated);
      await this.persist();

      return {...updated, entryCount: this.entries.get(input.id)?.size ?? 0};
    }

    const defaults = padDefaults({...input, ttlMs});
    const created: StoredPad = {
      id: input.id,
      ...defaults,
      createdAt: now,
      updatedAt: now,
    };

    this.pads.set(input.id, created);
    this.entries.set(input.id, new Map());
    await this.persist();

    return {...created, entryCount: 0};
  }

  async deletePad(id: string): Promise<boolean> {
    const existed = this.pads.delete(id);
    this.entries.delete(id);
    if (existed) await this.persist();

    return existed;
  }

  async readEntries(
    query: ScratchpadReadQuery,
    now = Date.now(),
  ): Promise<ScratchpadEntry[]> {
    if (this.prunePadExpired(query.padId, now) > 0) await this.persist();
    const bucket = this.entries.get(query.padId);
    if (!bucket) return [];

    let list: ScratchpadEntry[];

    if (query.key !== undefined) {
      const hit = bucket.get(query.key);
      list = hit && hit.expiresAt > now ? [hit] : [];
    } else {
      list = [...bucket.values()].filter(e => e.expiresAt > now);
    }

    if (query.prefix) {
      const prefix = query.prefix;
      list = list.filter(e => e.key.startsWith(prefix));
    }

    if (query.since !== undefined) {
      const since = query.since;
      list = list.filter(e => e.updatedAt >= since);
    }

    if (query.search) {
      const search = query.search;
      list = list.filter(e => entryMatchesSearch(e, search));
    }

    list.sort(
      (a, b) =>
        b.updatedAt - a.updatedAt ||
        b.createdAt - a.createdAt ||
        b.id.localeCompare(a.id),
    );

    return list
      .slice(
        0,
        Math.min(
          query.limit ?? MAX_SCRATCHPAD_READ_LIMIT,
          MAX_SCRATCHPAD_READ_LIMIT,
        ),
      )
      .map(cloneEntry);
  }

  async upsertEntry(
    input: ScratchpadUpsertEntryInput,
    now = Date.now(),
  ): Promise<ScratchpadEntry> {
    assertValidScratchpadPayload(input.content, input.data);
    const padTtlOverride =
      input.padTtlMs !== undefined
        ? assertValidScratchpadTtl(input.padTtlMs)
        : undefined;

    const entryTtlOverride =
      input.ttlMs !== undefined
        ? assertValidScratchpadTtl(input.ttlMs)
        : undefined;

    const actor = input.actor ?? 'user';
    this.prunePadExpired(input.padId, now);
    const existingPad = this.pads.get(input.padId);
    const bucket = this.entries.get(input.padId);
    const existing = bucket?.get(input.key);

    if (input.expectedVersion !== undefined) {
      const actual = existing?.version ?? 0;

      if (actual !== input.expectedVersion) {
        throw new ScratchpadConflictError(
          input.padId,
          input.key,
          input.expectedVersion,
          actual,
        );
      }
    }

    let padTtlMs: number;

    if (!existingPad) {
      const defaults = padDefaults({
        id: input.padId,
        title: input.padTitle,
        description: input.padDescription,
        kind: input.padKind,
        ttlMs: padTtlOverride,
      });

      this.pads.set(input.padId, {
        id: input.padId,
        ...defaults,
        createdAt: now,
        updatedAt: now,
      });

      padTtlMs = defaults.ttlMs;
    } else {
      if (padTtlOverride !== undefined) existingPad.ttlMs = padTtlOverride;
      existingPad.updatedAt = Math.max(existingPad.updatedAt, now);
      padTtlMs = existingPad.ttlMs;
    }

    let targetBucket = this.entries.get(input.padId);

    if (!targetBucket) {
      targetBucket = new Map();
      this.entries.set(input.padId, targetBucket);
    }

    const expiresAt = now + (entryTtlOverride ?? padTtlMs);

    const next = cloneEntry({
      id: existing?.id ?? `sp_${randomUUID()}`,
      padId: input.padId,
      key: input.key,
      content: input.content ?? existing?.content ?? '',
      data: input.data === undefined ? (existing?.data ?? null) : input.data,
      version: (existing?.version ?? 0) + 1,
      createdBy: existing?.createdBy ?? actor,
      updatedBy: actor,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      expiresAt,
    });

    targetBucket.set(input.key, next);
    await this.persist();

    return cloneEntry(next);
  }

  async appendEntry(
    input: ScratchpadAppendEntryInput,
    now = Date.now(),
  ): Promise<ScratchpadEntry> {
    const key = makeAppendKey(now, input.keyPrefix);

    return this.upsertEntry({...input, key, expectedVersion: 0}, now);
  }

  async deleteEntry(padId: string, keyOrId: string): Promise<boolean> {
    const bucket = this.entries.get(padId);
    if (!bucket) return false;

    let removed = bucket.delete(keyOrId);

    if (!removed) {
      for (const [k, v] of bucket) {
        if (v.id === keyOrId) {
          bucket.delete(k);
          removed = true;
          break;
        }
      }
    }

    if (removed) {
      const pad = this.pads.get(padId);
      if (pad) pad.updatedAt = Math.max(pad.updatedAt, Date.now());
      await this.persist();
    }

    return removed;
  }

  async snapshot(now = Date.now()): Promise<ScratchpadSnapshot> {
    const pads = await this.collectPads(now);
    const entries: ScratchpadEntry[] = [];

    for (const bucket of this.entries.values()) {
      for (const entry of bucket.values()) {
        if (entry.expiresAt > now) entries.push(cloneEntry(entry));
      }
    }

    return {pads, entries};
  }

  async restore(data: ScratchpadSnapshot): Promise<void> {
    this.load(normalizeSnapshot(data));
    await this.persist();
  }

  protected load(data: ScratchpadSnapshot): void {
    this.pads.clear();
    this.entries.clear();

    for (const {entryCount: _, ...pad} of data.pads) {
      this.pads.set(pad.id, pad);
      this.entries.set(pad.id, new Map());
    }

    for (const entry of data.entries)
      this.entries.get(entry.padId)!.set(entry.key, entry);
  }

  /** Hook overridden by `DocumentScratchpadStorage` to save after mutations. */
  protected async persist(): Promise<void> {
    // No-op in memory.
  }
}

/**
 * File-backed `ScratchpadStorage` built on `DocumentStore` so the host never touches `node:fs` directly
 * when running without Postgres/PGlite.
 */
export class DocumentScratchpadStorage extends MemoryScratchpadStorage {
  private loadedVersion?: number;
  private tail = Promise.resolve();

  constructor(
    private readonly documents: DocumentStore,
    private readonly docName = 'scratchpad.json',
  ) {
    super();
  }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      await this.sync();

      return operation();
    });

    this.tail = result.then(
      () => {},
      () => {
        // Discard any uncommitted mutations and reload before the next operation.
        this.loadedVersion = undefined;
        this.pads.clear();
        this.entries.clear();
      },
    );

    return result;
  }

  override async listPads(now?: number): Promise<ScratchpadPad[]> {
    return this.run(() => super.listPads(now));
  }

  override async getPad(
    id: string,
    now?: number,
  ): Promise<ScratchpadPad | null> {
    return this.run(() => super.getPad(id, now));
  }

  override async upsertPad(
    input: ScratchpadUpsertPadInput,
    now?: number,
  ): Promise<ScratchpadPad> {
    return this.run(() => super.upsertPad(input, now));
  }

  override async deletePad(id: string): Promise<boolean> {
    return this.run(() => super.deletePad(id));
  }

  override async readEntries(
    query: ScratchpadReadQuery,
    now?: number,
  ): Promise<ScratchpadEntry[]> {
    return this.run(() => super.readEntries(query, now));
  }

  override async upsertEntry(
    input: ScratchpadUpsertEntryInput,
    now?: number,
  ): Promise<ScratchpadEntry> {
    return this.run(() => super.upsertEntry(input, now));
  }

  override async deleteEntry(padId: string, keyOrId: string): Promise<boolean> {
    return this.run(() => super.deleteEntry(padId, keyOrId));
  }

  override async pruneExpired(now?: number): Promise<number> {
    return this.run(() => super.pruneExpired(now));
  }

  override async snapshot(now?: number): Promise<ScratchpadSnapshot> {
    return this.run(() => super.snapshot(now));
  }

  override async restore(data: ScratchpadSnapshot): Promise<void> {
    return this.run(() => super.restore(data));
  }

  private async sync(): Promise<void> {
    const version = await this.documents.version(this.docName);
    if (version === this.loadedVersion) return;
    const text = await this.documents.read(this.docName);
    const parsed = text ? parseLegacyScratchpadJson(text) : null;
    if (text && !parsed) await this.documents.setAside(this.docName, 'corrupt');

    this.load(parsed ?? {pads: [], entries: []});
    this.loadedVersion = version;
  }

  protected override async persist(): Promise<void> {
    const file: PersistedScratchpadFile = {
      v: 1,
      pads: [...this.pads.values()],
      entries: [...this.entries.values()].flatMap(b => [...b.values()]),
    };

    await this.documents.write(
      this.docName,
      `${JSON.stringify(file, null, 2)}\n`,
    );

    this.loadedVersion = await this.documents.version(this.docName);
  }
}
