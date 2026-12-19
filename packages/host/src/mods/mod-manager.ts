import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {extname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

import type {Attachment, ClientMsg, CoreEvent} from '@n8n-loop/protocol';
import {
  type ModCommandContribution,
  type ModEventPayload,
  type ModFile,
  ModManifest,
  type ModPanelContribution,
  type ModRailContribution,
  type ModRenderContext,
  type ModScope,
  type ModStatus,
  type ModStatusPillContribution,
  type ModThreadBadgeContribution,
  type ModThreadMenuContribution,
  type ModUiActionInput,
  type ModUiRenderInput,
  type ModUiRenderResult,
  type ModUiSnapshot,
  type ModsView,
  type ModView,
} from '@n8n-loop/protocol/host-api/mods';
import type {ShowViewInput} from '@n8n-loop/protocol/host-api/views';

import {DEFAULT_GROUP_ID, ModStore} from './mod-store';
import type {
  BotModEvent,
  BotPromptAddition,
  HostModContext,
  HostModDefinition,
  ModBotInfo,
  ModCommandDef,
  ModDeliverMessage,
  ModPanelDef,
  ModProjectInfo,
  ModRailPageDef,
  ModSaveAttachmentInput,
  ModStatusPillInput,
  ModThreadBadgeInput,
  ModThreadInfo,
  ModThreadMenuDef,
  ModThreadOwner,
  ModWorkspaceDir,
} from './types';

const MAX_RUNTIME_ERRORS = 3;
const MAX_VIEW_FILES = 12;
const MAX_FILE_BYTES = 64 * 1024;
const VIEWABLE_EXTS = new Set([
  '.json',
  '.ts',
  '.tsx',
  '.mts',
  '.js',
  '.jsx',
  '.mjs',
  '.css',
  '.html',
  '.md',
  '.txt',
]);

export interface WorkspaceModRoot {
  workspaceId: string;
  workspaceName: string;
  dir: string;
}

export interface ModManagerDeps {
  /** Root folder for user-wide mods (e.g. `<dataDir>/mods`). */
  userDir: string;
  /** Workspace roots to scan for `.n8n-loop/mods/` folders. */
  workspaceRoots(): WorkspaceModRoot[];
  /** Called whenever mod list, status, groups, or pause state changes. */
  changed(): void;
  /** Called whenever mod UI contributions (panels, rail pages, commands, badges, menus, pills) change. */
  uiChanged?(): void;
  /** Broadcasts a live event emitted by an active mod via ctx.emit(event, data). */
  emitEvent?(payload: ModEventPayload): void;
  /** Stages rendered mod HTML on disk so the preview protocol serves it across processes. */
  stageHtml?(html: string): string;
  projects?(): ModProjectInfo[];
  threads?(projectId?: string): ModThreadInfo[];
  allBots(): ModBotInfo[];
  getBot(id: string): ModBotInfo | undefined;
  botOfThread(threadId: string): ModBotInfo | undefined;
  deliver(threadId: string, message: ModDeliverMessage): string | null;
  events(threadId: string): readonly CoreEvent[];
  running(threadId: string): boolean;
  threadOwner(threadId: string): ModThreadOwner | undefined;
  respondApproval(
    threadId: string,
    msg: Extract<ClientMsg, {type: 'approval.respond'}>,
  ): Promise<void>;
  saveAttachment(
    threadId: string,
    input: ModSaveAttachmentInput,
  ): Promise<Attachment>;
  workspaceDirs(threadId: string): ModWorkspaceDir[];
}

interface DiscoveredMod {
  id: string;
  manifest: ModManifest;
  scope: ModScope;
  workspaceId?: string;
  workspaceName?: string;
  folderPath: string;
  files: ModFile[];
  parseError?: string;
}

interface ActiveMod {
  def: HostModDefinition;
  fingerprint: string;
  threadEventHandlers: Set<
    (threadId: string, event: CoreEvent) => void | Promise<void>
  >;
  turnFinishedHandlers: Set<(threadId: string) => void | Promise<void>>;
  botEventHandlers: Set<(event: BotModEvent) => void | Promise<void>>;
  botPromptExtenders: Set<
    (bot: ModBotInfo) => string | BotPromptAddition | void
  >;
  rpcHandlers: Map<string, (payload: unknown) => unknown | Promise<unknown>>;
  panels: Map<string, ModPanelDef>;
  railPages: Map<string, ModRailPageDef>;
  commands: Map<string, ModCommandDef>;
  threadMenus: Map<string, ModThreadMenuDef>;
  threadBadges: Map<string, ModThreadBadgeInput>;
  statusPills: Map<string, ModStatusPillInput>;
  errorCount: number;
  lastError?: string;
}

function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;

  return String(err);
}

function readModFiles(folderPath: string): ModFile[] {
  const files: ModFile[] = [];

  try {
    const entries = readdirSync(folderPath, {withFileTypes: true});
    entries.sort((a, b) => {
      if (a.name === 'mod.json') return -1;
      if (b.name === 'mod.json') return 1;

      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      if (files.length >= MAX_VIEW_FILES) break;
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.')) continue;
      if (!VIEWABLE_EXTS.has(extname(entry.name).toLowerCase())) continue;

      const full = join(folderPath, entry.name);

      try {
        const st = statSync(full);
        if (st.size > MAX_FILE_BYTES) continue;
        files.push({
          name: entry.name,
          content: readFileSync(full, 'utf8'),
        });
      } catch {
        // Ignore unreadable files.
      }
    }
  } catch {
    // Folder may have been deleted between scan and read.
  }

  return files;
}

function safeResolveEntry(folderPath: string, rel: string): string {
  const root = resolve(folderPath);
  const full = resolve(root, rel);

  if (full !== root && !full.startsWith(`${root}/`)) {
    throw new Error(`Mod entrypoint "${rel}" escapes its folder.`);
  }

  return full;
}

/**
 * Discovers, persists, loads, isolates, and dispatches hooks to host mods.
 */
function wrapModSlotHtml(rawHtml: string, context: ModRenderContext): string {
  const safeCtx = JSON.stringify(context).replace(/</g, '\\u003c');
  const injected = `<style id="n8n-loop-mod-theme">html,body{margin:0;padding:0;background:var(--color-canvas,transparent);color:var(--color-ink,inherit);font-family:var(--font-sans,system-ui,sans-serif);font-size:13px;line-height:1.45;}*{box-sizing:border-box;}</style>
<script>
(function(){
  var params = new URLSearchParams(location.search);
  var NONCE = params.get('nonce') || '';
  var seq = 0;
  var pending = new Map();
  var listeners = new Set();
  function applyTheme(vars, mode) {
    if (!vars || typeof vars !== 'object') return;
    var root = document.documentElement;
    if (mode) root.dataset.colorMode = mode;
    for (var k in vars) {
      if (Object.prototype.hasOwnProperty.call(vars, k) && vars[k]) {
        root.style.setProperty(k, vars[k]);
      }
    }
    root.style.colorScheme = mode === 'dark' ? 'dark' : 'light';
  }
  window.addEventListener('message', function(e) {
    var d = e.data;
    if (!d || d.__loopModNonce !== NONCE) return;
    if (d.type === 'theme') {
      applyTheme(d.vars, d.colorMode);
      return;
    }
    if (d.type === 'rpc-res') {
      var p = pending.get(d.reqId);
      if (!p) return;
      pending.delete(d.reqId);
      if (d.ok) p.resolve(d.value);
      else p.reject(new Error(d.error || 'RPC failed'));
    } else if (d.type === 'event') {
      listeners.forEach(function(fn) {
        try { fn(d.event, d.data); } catch (_) {}
      });
    }
  });
  window.n8nLoopMod = {
    context: ${safeCtx},
    rpc: function(method, payload) {
      return new Promise(function(resolve, reject) {
        var reqId = ++seq;
        pending.set(reqId, { resolve: resolve, reject: reject });
        window.parent.postMessage({ __loopModNonce: NONCE, type: 'rpc', reqId: reqId, method: method, payload: payload }, '*');
      });
    },
    onEvent: function(fn) {
      listeners.add(fn);
      return function() { listeners.delete(fn); };
    }
  };
  window.parent.postMessage({ __loopModNonce: NONCE, type: 'ready' }, '*');
})();
</script>`;

  if (/<head[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(/<head([^>]*)>/i, `<head$1>${injected}`);
  }

  if (/<html[^>]*>/i.test(rawHtml)) {
    return rawHtml.replace(
      /<html([^>]*)>/i,
      `<html$1><head><meta charset="utf-8">${injected}</head>`,
    );
  }

  return `<!doctype html><html><head><meta charset="utf-8">${injected}</head><body>${rawHtml}</body></html>`;
}

export class ModManager {
  private readonly discovered = new Map<string, DiscoveredMod>();
  private readonly active = new Map<string, ActiveMod>();
  private readonly runtimeErrors = new Map<
    string,
    {
      error: string;
      count: number;
      fingerprint: string;
      wasAutoDisabled?: boolean;
    }
  >();
  private loadSeq = 0;
  private started = false;

  constructor(
    private readonly store: ModStore,
    private readonly deps: ModManagerDeps,
  ) {}

  get userDir(): string {
    return this.deps.userDir;
  }

  /** Scans mod folders and starts every enabled, approved mod (unless globally paused). */
  async start(): Promise<void> {
    this.started = true;
    this.scan();

    if (!this.store.paused) {
      await this.syncAllActive();
    }

    this.deps.changed();
    this.deps.uiChanged?.();
  }

  /** Stops every running mod and flushes persisted state. */
  async stop(): Promise<void> {
    this.started = false;
    const ids = [...this.active.keys()];
    await Promise.allSettled(ids.map(id => this.stopMod(id)));
    await this.store.flush();
    this.deps.changed();
    this.deps.uiChanged?.();
  }

  /** Rescans disk and reconciles active mods. */
  async refresh(): Promise<ModsView> {
    this.scan();

    if (this.started) {
      await this.syncAllActive();
    }

    this.deps.changed();

    return this.view();
  }

  /** Current snapshot of all mods, groups, and global pause state for the renderer. */
  view(): ModsView {
    const mods: ModView[] = [];

    for (const item of this.discovered.values()) {
      const rec = this.store.record(item.id);
      const active = this.active.get(item.id);
      const errState = this.runtimeErrors.get(item.id);
      const approved = this.isApproved(item, rec);
      const enabled = Boolean(rec?.enabled && approved);

      let status: ModStatus;
      let error: string | undefined;
      let errorCount = 0;

      if (item.parseError) {
        status = 'error';
        error = item.parseError;
        errorCount = 1;
      } else if (errState) {
        status = 'error';
        error = errState.error;
        errorCount = errState.count;
      } else if (!approved) {
        status = 'needs-review';
      } else if (enabled && !this.store.paused) {
        status = 'active';

        if (active && active.errorCount > 0) {
          errorCount = active.errorCount;
          error = active.lastError;
        }
      } else {
        status = 'disabled';
      }

      mods.push({
        id: item.id,
        name: item.manifest.name,
        description: item.manifest.description,
        ...(item.manifest.icon ? {icon: item.manifest.icon} : {}),
        scope: item.scope,
        ...(item.workspaceId ? {workspaceId: item.workspaceId} : {}),
        ...(item.workspaceName ? {workspaceName: item.workspaceName} : {}),
        folderPath: item.folderPath,
        groupId: rec?.groupId ?? DEFAULT_GROUP_ID,
        enabled,
        approved,
        status,
        ...(error ? {error} : {}),
        errorCount,
        permissions: item.manifest.permissions ?? [],
        secrets: (item.manifest.secrets ?? []).map(s => ({
          key: s.key,
          label: s.label,
          ...(s.placeholder ? {placeholder: s.placeholder} : {}),
          required: Boolean(s.required),
          isSet: this.store.hasSecret(item.id, s.key),
        })),
        hasHost: Boolean(item.manifest.host),
        hasUi: Boolean(item.manifest.ui),
        rpcMethods: active ? [...active.rpcHandlers.keys()].sort() : [],
        files: item.files,
      });
    }

    mods.sort((a, b) => a.name.localeCompare(b.name));

    return {
      mods,
      groups: this.store.groups,
      paused: this.store.paused,
      userDir: this.deps.userDir,
    };
  }

  folderPath(modId?: string): string {
    if (!modId) {
      mkdirSync(this.deps.userDir, {recursive: true});

      return this.deps.userDir;
    }

    const found = this.discovered.get(modId);
    if (!found) throw new Error(`Mod "${modId}" not found.`);

    return found.folderPath;
  }

  async setEnabled(modId: string, enabled: boolean): Promise<ModsView> {
    const item = this.discovered.get(modId);
    if (!item) throw new Error(`Mod "${modId}" not found.`);
    if (item.parseError) throw new Error(item.parseError);

    const rec = this.store.record(modId);
    const approved = this.isApproved(item, rec);

    if (enabled && !approved) {
      throw new Error(
        'Review and approve this workspace mod before enabling it.',
      );
    }

    if (enabled) this.runtimeErrors.delete(modId);
    this.store.updateRecord(modId, {enabled});

    if (this.started) {
      if (enabled && !this.store.paused) {
        await this.startMod(item);
      } else {
        await this.stopMod(modId);
      }
    }

    this.deps.changed();

    return this.view();
  }

  async approve(modId: string, enable = true): Promise<ModsView> {
    const item = this.discovered.get(modId);
    if (!item) throw new Error(`Mod "${modId}" not found.`);
    if (item.parseError) throw new Error(item.parseError);

    this.runtimeErrors.delete(modId);
    this.store.updateRecord(modId, {
      approved: true,
      approvedPath: item.folderPath,
      enabled: enable,
    });

    if (this.started && enable && !this.store.paused) {
      await this.startMod(item);
    }

    this.deps.changed();

    return this.view();
  }

  setGroup(modId: string, groupId: string): ModsView {
    if (!this.discovered.has(modId))
      throw new Error(`Mod "${modId}" not found.`);

    if (!this.store.groups.some(g => g.id === groupId)) {
      throw new Error('Mod group not found.');
    }

    this.store.updateRecord(modId, {groupId});
    this.deps.changed();

    return this.view();
  }

  async setSecrets(
    modId: string,
    secrets: Record<string, string>,
  ): Promise<ModsView> {
    const item = this.discovered.get(modId);
    if (!item) throw new Error(`Mod "${modId}" not found.`);

    this.store.setSecrets(modId, secrets);

    // Restart an active mod so it picks up updated secrets cleanly.
    if (this.started && this.active.has(modId) && !this.store.paused) {
      await this.stopMod(modId);
      this.runtimeErrors.delete(modId);
      await this.startMod(item);
    }

    this.deps.changed();

    return this.view();
  }

  async remove(modId: string): Promise<ModsView> {
    const item = this.discovered.get(modId);
    await this.stopMod(modId);
    this.pruneCacheForMod(modId);
    this.runtimeErrors.delete(modId);
    this.store.removeMod(modId);

    if (item) {
      this.discovered.delete(modId);

      if (existsSync(item.folderPath)) {
        rmSync(item.folderPath, {recursive: true, force: true});
      }
    }

    this.deps.changed();

    return this.view();
  }

  async setPaused(paused: boolean): Promise<ModsView> {
    this.store.setPaused(paused);

    if (this.started) {
      if (paused) {
        const ids = [...this.active.keys()];
        await Promise.allSettled(ids.map(id => this.stopMod(id)));
      } else {
        await this.syncAllActive();
      }
    }

    this.deps.changed();

    return this.view();
  }

  createGroup(name: string): ModsView {
    this.store.createGroup(name);
    this.deps.changed();

    return this.view();
  }

  renameGroup(id: string, name: string): ModsView {
    this.store.renameGroup(id, name);
    this.deps.changed();

    return this.view();
  }

  deleteGroup(id: string): ModsView {
    this.store.deleteGroup(id);
    this.deps.changed();

    return this.view();
  }

  async setGroupEnabled(groupId: string, enabled: boolean): Promise<ModsView> {
    for (const item of this.discovered.values()) {
      const rec = this.store.record(item.id);
      const itemGroup = rec?.groupId ?? DEFAULT_GROUP_ID;
      if (itemGroup !== groupId) continue;

      const approved = this.isApproved(item, rec);
      if (enabled && (!approved || item.parseError)) continue;

      if (enabled) this.runtimeErrors.delete(item.id);
      this.store.updateRecord(item.id, {enabled});

      if (this.started) {
        if (enabled && !this.store.paused) {
          await this.startMod(item);
        } else {
          await this.stopMod(item.id);
        }
      }
    }

    this.deps.changed();

    return this.view();
  }

  /** Returns all UI contributions currently registered by active mods. */
  uiSnapshot(): ModUiSnapshot {
    const panels: ModPanelContribution[] = [];
    const railPages: ModRailContribution[] = [];
    const commands: ModCommandContribution[] = [];
    const threadBadges: ModThreadBadgeContribution[] = [];
    const threadMenus: ModThreadMenuContribution[] = [];
    const statusPills: ModStatusPillContribution[] = [];

    for (const [modId, active] of this.active) {
      const modName = this.discovered.get(modId)?.manifest.name ?? modId;

      for (const panel of active.panels.values()) {
        panels.push({
          id: panel.id,
          modId,
          modName,
          title: panel.title,
          icon: panel.icon,
          badge: panel.badge,
          order: panel.order,
          mode: panel.render ? 'view' : 'html',
          when: panel.when ?? 'always',
        });
      }

      for (const page of active.railPages.values()) {
        railPages.push({
          id: page.id,
          modId,
          modName,
          title: page.title,
          icon: page.icon,
          badge: page.badge,
          order: page.order,
          mode: page.render ? 'view' : 'html',
        });
      }

      for (const cmd of active.commands.values()) {
        commands.push({
          id: cmd.id,
          modId,
          modName,
          title: cmd.title,
          subtitle: cmd.subtitle,
          icon: cmd.icon,
          group: cmd.group,
        });
      }

      for (const [threadId, badge] of active.threadBadges) {
        threadBadges.push({
          id: badge.id ?? `${modId}:${threadId}`,
          modId,
          threadId,
          label: badge.label,
          icon: badge.icon,
          tone: badge.tone ?? 'neutral',
          tooltip: badge.tooltip,
        });
      }

      for (const menu of active.threadMenus.values()) {
        threadMenus.push({
          id: menu.id,
          modId,
          modName,
          label: menu.label,
          icon: menu.icon,
        });
      }

      for (const [pillId, pill] of active.statusPills) {
        statusPills.push({
          id: pillId,
          modId,
          modName,
          slot: pill.slot,
          label: pill.label,
          detail: pill.detail,
          icon: pill.icon,
          tone: pill.tone ?? 'neutral',
          rpcMethod: pill.rpcMethod,
          rpcPayload: pill.rpcPayload,
        });
      }
    }

    const byOrder = (
      a: {order?: number; title: string},
      b: {order?: number; title: string},
    ) => (a.order ?? 100) - (b.order ?? 100) || a.title.localeCompare(b.title);

    panels.sort(byOrder);
    railPages.sort(byOrder);
    commands.sort((a, b) => a.title.localeCompare(b.title));
    threadMenus.sort((a, b) => a.label.localeCompare(b.label));

    return {
      panels,
      railPages,
      commands,
      threadBadges,
      threadMenus,
      statusPills,
    };
  }

  /** Renders a mod's registered panel or rail page. */
  async renderUi(input: ModUiRenderInput): Promise<ModUiRenderResult> {
    const active = this.active.get(input.modId);
    const item = this.discovered.get(input.modId);

    if (!active || !item) {
      throw new Error(`Mod "${input.modId}" is not active.`);
    }

    const def =
      input.kind === 'panel'
        ? active.panels.get(input.slotId)
        : active.railPages.get(input.slotId);

    if (!def) {
      throw new Error(
        `Mod "${input.modId}" has no ${input.kind} "${input.slotId}".`,
      );
    }

    const context: ModRenderContext = input.context ?? {};

    try {
      if (def.render) {
        const out = (await def.render(context)) as
          | ShowViewInput
          | {kind: 'view'; view: ShowViewInput}
          | {kind: 'html'; html: string};

        if (out && typeof out === 'object' && 'kind' in out) {
          if (out.kind === 'html') {
            const wrapped = wrapModSlotHtml(out.html, context);

            return {
              kind: 'html',
              html: wrapped,
              url: this.deps.stageHtml?.(wrapped),
            };
          }

          return {kind: 'view', view: out.view};
        }

        return {kind: 'view', view: out};
      }

      if (def.renderHtml) {
        const raw = await def.renderHtml(context);
        const wrapped = wrapModSlotHtml(raw, context);

        return {
          kind: 'html',
          html: wrapped,
          url: this.deps.stageHtml?.(wrapped),
        };
      }

      if (def.htmlFile) {
        const full = safeResolveEntry(item.folderPath, def.htmlFile);

        if (!existsSync(full)) {
          throw new Error(`HTML file "${def.htmlFile}" was not found.`);
        }

        const raw = readFileSync(full, 'utf8');
        const wrapped = wrapModSlotHtml(raw, context);

        return {
          kind: 'html',
          html: wrapped,
          url: this.deps.stageHtml?.(wrapped),
        };
      }

      throw new Error(
        `Mod "${input.modId}" ${input.kind} "${input.slotId}" defines neither render, renderHtml, nor htmlFile.`,
      );
    } catch (err) {
      this.recordRuntimeError(input.modId, active, err);
      throw err;
    }
  }

  /** Runs a mod-registered Command Palette or thread context-menu action. */
  async runUiAction(input: ModUiActionInput): Promise<unknown> {
    const active = this.active.get(input.modId);

    if (!active) {
      throw new Error(`Mod "${input.modId}" is not active.`);
    }

    const context: ModRenderContext = input.context ?? {};
    const target =
      input.kind === 'command'
        ? active.commands.get(input.itemId)
        : active.threadMenus.get(input.itemId);

    if (!target) {
      throw new Error(
        `Mod "${input.modId}" has no ${input.kind} "${input.itemId}".`,
      );
    }

    try {
      return await target.run(context);
    } catch (err) {
      this.recordRuntimeError(input.modId, active, err);
      throw err;
    }
  }

  async callRpc(
    modId: string,
    method: string,
    payload: unknown,
  ): Promise<unknown> {
    const active = this.active.get(modId);
    if (!active) throw new Error(`Mod "${modId}" is not active.`);

    const handler = active.rpcHandlers.get(method);

    if (!handler) {
      throw new Error(`Mod "${modId}" has no RPC method "${method}".`);
    }

    try {
      return await handler(payload);
    } catch (err) {
      this.recordRuntimeError(modId, active, err);
      throw err;
    }
  }

  /** Forwards a live thread CoreEvent to every active mod subscribed to `onThreadEvent`. */
  onThreadEvent(threadId: string, event: CoreEvent): void {
    if (this.store.paused) return;

    for (const [modId, active] of this.active) {
      for (const fn of active.threadEventHandlers) {
        this.runSafe(modId, active, () => fn(threadId, event));
      }
    }
  }

  /** Notifies active mods when a thread's turn finishes. */
  onTurnFinished(threadId: string): void {
    if (this.store.paused) return;

    for (const [modId, active] of this.active) {
      for (const fn of active.turnFinishedHandlers) {
        this.runSafe(modId, active, () => fn(threadId));
      }
    }
  }

  /** Notifies active mods when a bot is created, updated, removed, or delegates work. */
  onBotEvent(event: BotModEvent): void {
    if (this.store.paused) return;

    for (const [modId, active] of this.active) {
      for (const fn of active.botEventHandlers) {
        this.runSafe(modId, active, () => fn(event));
      }
    }
  }

  /**
   * Collects prompt additions from active mods for a bot's system context, plus whether any mod
   * gives this bot an external messaging channel (so Loop drops the "only in this app" limit).
   */
  botPromptAdditions(bot: ModBotInfo): {
    sections: string[];
    hasExternalChannel: boolean;
  } {
    if (this.store.paused) {
      return {sections: [], hasExternalChannel: false};
    }

    const sections: string[] = [];
    let hasExternalChannel = false;

    for (const [modId, active] of this.active) {
      for (const fn of active.botPromptExtenders) {
        try {
          const result = fn(bot);
          if (!result) continue;

          if (typeof result === 'string') {
            if (result.trim()) sections.push(result.trim());
          } else {
            if (result.text.trim()) sections.push(result.text.trim());
            if (result.externalChannel) hasExternalChannel = true;
          }
        } catch (err) {
          this.recordRuntimeError(modId, active, err);
        }
      }
    }

    return {sections, hasExternalChannel};
  }

  private scan(): void {
    const next = new Map<string, DiscoveredMod>();

    const scanRoot = (
      rootDir: string,
      scope: ModScope,
      workspace?: {id: string; name: string},
    ) => {
      if (!existsSync(rootDir)) return;

      let entries;

      try {
        entries = readdirSync(rootDir, {withFileTypes: true});
      } catch {
        return;
      }

      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) continue;

        const folderPath = join(rootDir, entry.name);
        const manifestPath = join(folderPath, 'mod.json');
        if (!existsSync(manifestPath)) continue;

        const files = readModFiles(folderPath);

        try {
          const raw = JSON.parse(readFileSync(manifestPath, 'utf8'));
          const parsed = ModManifest.safeParse(raw);

          if (!parsed.success) {
            const fallbackId = entry.name
              .toLowerCase()
              .replace(/[^a-z0-9-]/g, '-');

            if (!next.has(fallbackId)) {
              next.set(fallbackId, {
                id: fallbackId,
                manifest: {
                  id: fallbackId,
                  name: entry.name,
                  description: 'Invalid mod.json manifest',
                },
                scope,
                ...(workspace
                  ? {workspaceId: workspace.id, workspaceName: workspace.name}
                  : {}),
                folderPath,
                files,
                parseError: `Invalid mod.json: ${parsed.error.issues[0]?.message ?? 'schema mismatch'}`,
              });
            }

            continue;
          }

          const manifest = parsed.data;
          if (next.has(manifest.id)) continue;

          const groupId = manifest.group
            ? this.store.ensureGroup(manifest.group)
            : DEFAULT_GROUP_ID;

          this.store.ensureRecord(manifest.id, {
            enabled: scope === 'user',
            approved: scope === 'user',
            groupId,
          });

          next.set(manifest.id, {
            id: manifest.id,
            manifest,
            scope,
            ...(workspace
              ? {workspaceId: workspace.id, workspaceName: workspace.name}
              : {}),
            folderPath,
            files,
          });
        } catch (err) {
          const fallbackId = entry.name
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-');

          if (!next.has(fallbackId)) {
            next.set(fallbackId, {
              id: fallbackId,
              manifest: {
                id: fallbackId,
                name: entry.name,
                description: 'Could not read mod.json',
              },
              scope,
              ...(workspace
                ? {workspaceId: workspace.id, workspaceName: workspace.name}
                : {}),
              folderPath,
              files,
              parseError: `Could not parse mod.json: ${errorMessage(err)}`,
            });
          }
        }
      }
    };

    // User mods take precedence on id collisions.
    scanRoot(this.deps.userDir, 'user');

    for (const ws of this.deps.workspaceRoots()) {
      scanRoot(join(ws.dir, '.n8n-loop', 'mods'), 'workspace', {
        id: ws.workspaceId,
        name: ws.workspaceName,
      });
    }

    this.discovered.clear();
    for (const [id, item] of next) this.discovered.set(id, item);
  }

  private isApproved(
    item: DiscoveredMod,
    rec: ReturnType<ModStore['record']>,
  ): boolean {
    if (item.scope === 'user') return rec?.approved ?? true;

    return Boolean(rec?.approved && rec.approvedPath === item.folderPath);
  }

  private modFingerprint(item: DiscoveredMod): string {
    const parts = [item.folderPath, item.manifest.host ?? ''];

    if (item.manifest.host) {
      try {
        const entryPath = safeResolveEntry(item.folderPath, item.manifest.host);

        if (existsSync(entryPath)) {
          const st = statSync(entryPath);
          parts.push(String(st.mtimeMs), String(st.size));
        } else {
          parts.push('missing');
        }
      } catch {
        parts.push('invalid');
      }
    }

    return parts.join('|');
  }

  private pruneCacheForMod(modId: string, keepFile?: string): void {
    const cacheDir = join(this.deps.userDir, '.cache');
    if (!existsSync(cacheDir)) return;

    const escaped = modId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const pattern = new RegExp(`^${escaped}-\\d+\\.mjs$`);

    try {
      for (const entry of readdirSync(cacheDir)) {
        if (!pattern.test(entry)) continue;
        const full = join(cacheDir, entry);
        if (keepFile && full === keepFile) continue;

        try {
          rmSync(full, {force: true});
        } catch {
          // Best-effort cleanup.
        }
      }
    } catch {
      // Cache dir unreadable.
    }
  }

  private pruneOrphanedCache(): void {
    const cacheDir = join(this.deps.userDir, '.cache');
    if (!existsSync(cacheDir)) return;

    try {
      for (const entry of readdirSync(cacheDir)) {
        const match = /^(.+)-\d+\.mjs$/.exec(entry);
        if (!match) continue;
        const id = match[1]!;
        if (this.discovered.has(id)) continue;

        try {
          rmSync(join(cacheDir, entry), {force: true});
        } catch {
          // Best-effort cleanup.
        }
      }
    } catch {
      // Cache dir unreadable.
    }
  }

  private async syncAllActive(): Promise<void> {
    // Stop mods that were removed, disabled, unapproved, or changed on disk.
    for (const [id, active] of Array.from(this.active.entries())) {
      const item = this.discovered.get(id);
      const rec = this.store.record(id);

      if (
        !item ||
        item.parseError ||
        !rec?.enabled ||
        !this.isApproved(item, rec) ||
        active.fingerprint !== this.modFingerprint(item)
      ) {
        await this.stopMod(id);
        this.pruneCacheForMod(id);
      }
    }

    this.pruneOrphanedCache();

    if (this.store.paused) return;

    // Start mods that should be active and aren't yet (and retry errored mods whose files changed on disk).
    for (const item of this.discovered.values()) {
      if (item.parseError || this.active.has(item.id)) continue;
      let rec = this.store.record(item.id);
      if (!rec || !this.isApproved(item, rec)) continue;

      const errState = this.runtimeErrors.get(item.id);
      const fp = this.modFingerprint(item);

      if (errState) {
        if (errState.fingerprint === fp) continue;
        // Source changed on disk — clear stale error and re-enable if it was auto-disabled.
        this.runtimeErrors.delete(item.id);

        if (errState.wasAutoDisabled && !rec.enabled) {
          rec = this.store.updateRecord(item.id, {enabled: true});
        }
      }

      if (!rec.enabled) continue;
      await this.startMod(item);
    }
  }

  private async loadHostModule(
    item: DiscoveredMod,
  ): Promise<HostModDefinition> {
    const entryRel = item.manifest.host!;
    const entryPath = safeResolveEntry(item.folderPath, entryRel);

    if (!existsSync(entryPath)) {
      throw new Error(`Host entrypoint "${entryRel}" was not found.`);
    }

    const ext = extname(entryPath).toLowerCase();
    const version = ++this.loadSeq;
    let importPath = entryPath;

    if (ext === '.ts' || ext === '.mts') {
      const cacheDir = join(this.deps.userDir, '.cache');
      mkdirSync(cacheDir, {recursive: true});
      const source = readFileSync(entryPath, 'utf8');
      const stripped = stripTypeScriptTypes(source, {mode: 'strip'});
      importPath = join(cacheDir, `${item.id}-${version}.mjs`);
      writeFileSync(importPath, stripped, 'utf8');
      this.pruneCacheForMod(item.id, importPath);
    }

    const url = `${pathToFileURL(importPath).href}?v=${version}`;
    const mod = (await import(url)) as {
      default?: HostModDefinition;
    } & HostModDefinition;

    const def = mod.default ?? mod;

    if (
      !def ||
      (typeof def.onStart !== 'function' && typeof def.onStop !== 'function')
    ) {
      throw new Error(
        `Host entrypoint "${entryRel}" must export an object with onStart or onStop.`,
      );
    }

    return def;
  }

  private createContext(
    item: DiscoveredMod,
    active: ActiveMod,
  ): HostModContext {
    const modId = item.id;

    return {
      modId,
      manifest: item.manifest,
      folderPath: item.folderPath,
      storage: {
        get: <T = unknown>(key: string) =>
          this.store.getStorageValue<T>(modId, key),
        set: (key, value) => this.store.setStorageValue(modId, key, value),
        delete: key => this.store.deleteStorageValue(modId, key),
        all: () => this.store.allStorage(modId),
      },
      secrets: {
        get: key => this.store.getSecret(modId, key),
        has: key => this.store.hasSecret(modId, key),
      },
      rpc: {
        handle: (method, fn) => {
          active.rpcHandlers.set(method, fn);

          return () => {
            if (active.rpcHandlers.get(method) === fn) {
              active.rpcHandlers.delete(method);
            }
          };
        },
      },
      onThreadEvent: fn => {
        active.threadEventHandlers.add(fn);

        return () => active.threadEventHandlers.delete(fn);
      },
      onTurnFinished: fn => {
        active.turnFinishedHandlers.add(fn);

        return () => active.turnFinishedHandlers.delete(fn);
      },
      onBotEvent: fn => {
        active.botEventHandlers.add(fn);

        return () => active.botEventHandlers.delete(fn);
      },
      extendBotPrompt: fn => {
        active.botPromptExtenders.add(fn);

        return () => active.botPromptExtenders.delete(fn);
      },
      bots: {
        all: () => this.deps.allBots(),
        get: id => this.deps.getBot(id),
        ofThread: threadId => this.deps.botOfThread(threadId),
        deliver: (threadId, message) =>
          this.deps.deliver(threadId, {
            ...message,
            external: message.external ?? {modId},
          }),
      },
      threads: {
        events: threadId => this.deps.events(threadId),
        running: threadId => this.deps.running(threadId),
        owner: threadId => this.deps.threadOwner(threadId),
        respondApproval: (threadId, msg) =>
          this.deps.respondApproval(threadId, msg),
        saveAttachment: (threadId, input) =>
          this.deps.saveAttachment(threadId, input),
        workspaceDirs: threadId => this.deps.workspaceDirs(threadId),
      },
      emit: (event, data) => {
        if (this.active.get(modId) !== active) return;
        this.deps.emitEvent?.({modId, event, data});
      },
      ui: {
        registerPanel: def => {
          active.panels.set(def.id, def);
          this.deps.uiChanged?.();

          return () => {
            if (active.panels.get(def.id) === def) {
              active.panels.delete(def.id);
              this.deps.uiChanged?.();
            }
          };
        },
        registerRailPage: def => {
          active.railPages.set(def.id, def);
          this.deps.uiChanged?.();

          return () => {
            if (active.railPages.get(def.id) === def) {
              active.railPages.delete(def.id);
              this.deps.uiChanged?.();
            }
          };
        },
        registerCommand: def => {
          active.commands.set(def.id, def);
          this.deps.uiChanged?.();

          return () => {
            if (active.commands.get(def.id) === def) {
              active.commands.delete(def.id);
              this.deps.uiChanged?.();
            }
          };
        },
        registerThreadMenu: def => {
          active.threadMenus.set(def.id, def);
          this.deps.uiChanged?.();

          return () => {
            if (active.threadMenus.get(def.id) === def) {
              active.threadMenus.delete(def.id);
              this.deps.uiChanged?.();
            }
          };
        },
        setThreadBadge: (threadId, badge) => {
          if (badge === null) active.threadBadges.delete(threadId);
          else active.threadBadges.set(threadId, badge);
          this.deps.uiChanged?.();
        },
        setStatusPill: (id, pill) => {
          if (pill === null) active.statusPills.delete(id);
          else active.statusPills.set(id, pill);
          this.deps.uiChanged?.();
        },
      },
      workspace: {
        projects: () => this.deps.projects?.() ?? [],
        threads: projectId => this.deps.threads?.(projectId) ?? [],
      },
      log: {
        info: (...args) => console.info(`[mod:${modId}]`, ...args),
        warn: (...args) => console.warn(`[mod:${modId}]`, ...args),
        error: (...args) => console.error(`[mod:${modId}]`, ...args),
      },
    };
  }

  private async startMod(item: DiscoveredMod): Promise<void> {
    await this.stopMod(item.id);
    if (!item.manifest.host) return;

    try {
      const fingerprint = this.modFingerprint(item);
      const def = await this.loadHostModule(item);
      const active: ActiveMod = {
        def,
        fingerprint,
        threadEventHandlers: new Set(),
        turnFinishedHandlers: new Set(),
        botEventHandlers: new Set(),
        botPromptExtenders: new Set(),
        rpcHandlers: new Map(),
        panels: new Map(),
        railPages: new Map(),
        commands: new Map(),
        threadMenus: new Map(),
        threadBadges: new Map(),
        statusPills: new Map(),
        errorCount: 0,
      };

      const ctx = this.createContext(item, active);
      this.active.set(item.id, active);

      if (def.onStart) {
        await def.onStart(ctx);
      }

      this.runtimeErrors.delete(item.id);
      this.deps.uiChanged?.();
    } catch (err) {
      this.active.delete(item.id);
      this.deps.uiChanged?.();
      const msg = errorMessage(err);
      this.runtimeErrors.set(item.id, {
        error: msg,
        count: 1,
        fingerprint: this.modFingerprint(item),
        wasAutoDisabled: true,
      });

      this.store.updateRecord(item.id, {enabled: false});
      console.error(`[mod:${item.id}] failed to start:`, err);
    }
  }

  private async stopMod(modId: string): Promise<void> {
    const active = this.active.get(modId);
    if (!active) return;

    this.active.delete(modId);
    active.threadEventHandlers.clear();
    active.turnFinishedHandlers.clear();
    active.botEventHandlers.clear();
    active.botPromptExtenders.clear();
    const hadUi =
      active.panels.size > 0 ||
      active.railPages.size > 0 ||
      active.commands.size > 0 ||
      active.threadMenus.size > 0 ||
      active.threadBadges.size > 0 ||
      active.statusPills.size > 0;

    active.rpcHandlers.clear();
    active.panels.clear();
    active.railPages.clear();
    active.commands.clear();
    active.threadMenus.clear();
    active.threadBadges.clear();
    active.statusPills.clear();

    if (hadUi) this.deps.uiChanged?.();

    try {
      await active.def.onStop?.();
    } catch (err) {
      console.warn(`[mod:${modId}] onStop threw:`, err);
    }
  }

  private runSafe(
    modId: string,
    active: ActiveMod,
    fn: () => void | Promise<void>,
  ): void {
    try {
      const out = fn();

      if (out && typeof (out as Promise<void>).then === 'function') {
        void (out as Promise<void>).catch(err =>
          this.recordRuntimeError(modId, active, err),
        );
      }
    } catch (err) {
      this.recordRuntimeError(modId, active, err);
    }
  }

  private recordRuntimeError(
    modId: string,
    active: ActiveMod,
    err: unknown,
  ): void {
    const msg = errorMessage(err);
    active.errorCount += 1;
    active.lastError = msg;
    console.error(`[mod:${modId}] runtime error (${active.errorCount}):`, err);

    if (active.errorCount >= MAX_RUNTIME_ERRORS) {
      this.runtimeErrors.set(modId, {
        error: `Stopped working after ${active.errorCount} errors: ${msg}`,
        count: active.errorCount,
        fingerprint: active.fingerprint,
        wasAutoDisabled: true,
      });

      this.store.updateRecord(modId, {enabled: false});
      void this.stopMod(modId).finally(() => this.deps.changed());
    } else {
      this.deps.changed();
    }
  }
}
