import {z} from 'zod';

import {McpServerName} from '../mcp.ts';
import type {ModAppActionId} from './app-actions.ts';
import type {ShowViewInput} from './views.ts';

/** Where a mod lives: user-wide in the Loop data folder, or shared inside a workspace's `.n8n-loop/mods/`. */
export const ModScope = z.enum(['user', 'workspace']);
export type ModScope = z.infer<typeof ModScope>;

/** Lifecycle state of a discovered mod. */
export const ModStatus = z.enum([
  'active',
  'disabled',
  'needs-review',
  'error',
]);
export type ModStatus = z.infer<typeof ModStatus>;

/** One secret a mod asks the user to enter (encrypted on disk; never readable by the agent). */
export const ModSecretSpec = z.object({
  key: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  label: z.string().min(1).max(80),
  placeholder: z.string().max(120).optional(),
  required: z.boolean().optional(),
});
export type ModSecretSpec = z.infer<typeof ModSecretSpec>;

/** One selectable option for a `select` mod setting. */
export const ModSettingOption = z.object({
  value: z.string().min(1).max(120),
  label: z.string().min(1).max(80),
});
export type ModSettingOption = z.infer<typeof ModSettingOption>;

const ModSettingKey = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/);

/** One declarative setting a mod asks the user to configure in Settings → Mods. */
export const ModSettingSpec = z.discriminatedUnion('type', [
  z.object({
    key: ModSettingKey,
    type: z.literal('string'),
    label: z.string().min(1).max(80),
    description: z.string().max(240).optional(),
    placeholder: z.string().max(120).optional(),
    default: z.string().max(2000).optional(),
    /** Shown as a field of several lines. */
    multiline: z.boolean().optional(),
  }),
  z.object({
    key: ModSettingKey,
    type: z.literal('number'),
    label: z.string().min(1).max(80),
    description: z.string().max(240).optional(),
    placeholder: z.string().max(120).optional(),
    default: z.number().finite().optional(),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    step: z.number().positive().finite().optional(),
  }),
  z.object({
    key: ModSettingKey,
    type: z.literal('boolean'),
    label: z.string().min(1).max(80),
    description: z.string().max(240).optional(),
    default: z.boolean().optional(),
  }),
  z.object({
    key: ModSettingKey,
    type: z.literal('select'),
    label: z.string().min(1).max(80),
    description: z.string().max(240).optional(),
    options: z.array(ModSettingOption).min(1).max(50),
    default: z.string().min(1).max(120).optional(),
  }),
]);
export type ModSettingSpec = z.infer<typeof ModSettingSpec>;

export const ModSettingValue = z.union([
  z.string().max(2000),
  z.number().finite(),
  z.boolean(),
]);
export type ModSettingValue = z.infer<typeof ModSettingValue>;

/** Capabilities a mod declares in `mod.json`, shown in plain language in Settings and review cards. */
export const ModPermission = z.enum([
  'threads.events',
  'threads.deliver',
  'threads.draft',
  'threads.create',
  'threads.prompt',
  'threads.approvals',
  'threads.attachments',
  'agent.tools',
  'bots.read',
  'bots.events',
  'bots.prompt',
  'bots.triggers',
  'ui.slots',
  'app.control',
  'browser.open',
  'workspace.read',
  'mcp.read',
  'mcp.write',
  'tasks.read',
  'tasks.write',
  'network',
  'window.control',
]);
export type ModPermission = z.infer<typeof ModPermission>;

const ModMcpServerKey = z.union([z.literal('*'), McpServerName]);

/** Per-server allowlist of MCP tool names a mod may call (or `"*"` as server/tool wildcard). */
export const ModMcpPermissions = z
  .record(ModMcpServerKey, z.array(z.string().min(1).max(120)).min(1).max(50))
  .refine(
    record => Object.keys(record).length <= 20,
    'At most 20 MCP servers may be declared.',
  );
export type ModMcpPermissions = z.infer<typeof ModMcpPermissions>;

/** Portable logical MCP dependency declared in `mod.json` and bound to the user's connected servers. */
export const ModMcpSlotSpec = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  label: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
  /** Substrings or exact server names used to auto-match connected MCP servers. */
  match: z.array(z.string().min(1).max(80)).max(10).optional(),
  required: z.boolean().optional(),
  multiple: z.boolean().optional(),
  tools: z.array(z.string().min(1).max(120)).min(1).max(50).optional(),
  write: z.boolean().optional(),
});
export type ModMcpSlotSpec = z.infer<typeof ModMcpSlotSpec>;

/** A mod another one works with, and the repository to get it from. */
export const ModRequirement = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  from: z.string().min(1).max(300).optional(),
});
export type ModRequirement = z.infer<typeof ModRequirement>;

/** Shape of a mod's `mod.json` manifest on disk. */
export const ModManifest = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(240),
  icon: z.string().max(256).optional(),
  group: z.string().min(1).max(60).optional(),
  /** Its own version, such as "1.2.0". Only shown, so one that reads oddly stops nothing. */
  version: z.string().min(1).max(64).optional().catch(undefined),
  /** The oldest n8n Werk it runs in, as ">=0.1.97". */
  werk: z
    .string()
    .regex(/^>=\d+\.\d+\.\d+$/, 'write it as ">=0.1.97"')
    .optional(),
  /** Mods it does nothing without. */
  requires: z.array(ModRequirement).max(10).optional(),
  host: z.string().min(1).max(120).optional(),
  /** A script that runs in the app's window (`window-mods.ts`). Needs `window.control`, and a person's approval. */
  window: z.string().min(1).max(120).optional(),
  settings: z.array(ModSettingSpec).max(30).optional(),
  secrets: z.array(ModSecretSpec).max(20).optional(),
  permissions: z.array(ModPermission).max(30).optional(),
  mcp: ModMcpPermissions.optional(),
  mcpSlots: z.array(ModMcpSlotSpec).max(10).optional(),
});
export type ModManifest = z.infer<typeof ModManifest>;

export const ModGroupId = z.string().min(1).max(64);
export const ModId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export interface ModGroup {
  id: string;
  name: string;
}

export interface ModWorkspaceOption {
  id: string;
  name: string;
  isBot?: boolean;
}

export interface ModFile {
  name: string;
  content: string;
}

export interface ModSecretView {
  key: string;
  label: string;
  placeholder?: string;
  required: boolean;
  /** True when a non-empty encrypted value is saved; raw secret values are never sent to the renderer. */
  isSet: boolean;
}

export type ModSettingView = ModSettingSpec & {
  /** Resolved current value (stored override, or manifest default). */
  value?: ModSettingValue;
  /** True when the user has explicitly saved an override differing from the manifest default. */
  isSet: boolean;
};

export interface ModMcpSlotBindingView {
  spec: ModMcpSlotSpec;
  boundServers: string[];
}

/** Identifier for a bot trigger event registered by a host mod. */
export const ModTriggerEventId = z
  .string()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
export type ModTriggerEventId = z.infer<typeof ModTriggerEventId>;

/** One selectable option for a mod trigger event field. */
export const ModTriggerFieldOption = z.object({
  value: z.string().min(1).max(200),
  label: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
});
export type ModTriggerFieldOption = z.infer<typeof ModTriggerFieldOption>;

/** One filterable field on a mod trigger event, shown as a picker in Bot Settings and to bots. */
export const ModTriggerFieldSpec = z.object({
  key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,59}$/),
  label: z.string().min(1).max(80),
  /** How the picker reads with nothing picked, e.g. "Any environment". */
  any: z.string().min(1).max(80).optional(),
  /** Known values shown in a dropdown picker; when omitted, users and bots can still match by exact value. */
  options: z.array(ModTriggerFieldOption).max(50).optional(),
  /** True when values are workspace/project IDs. */
  projects: z.boolean().optional(),
});
export type ModTriggerFieldSpec = z.infer<typeof ModTriggerFieldSpec>;

/** One trigger event type a host mod registers for bots to listen to. */
export const ModTriggerEventSpec = z.object({
  id: ModTriggerEventId,
  label: z.string().min(1).max(80),
  description: z.string().max(240).optional(),
  fields: z.array(ModTriggerFieldSpec).max(10).optional(),
  example: z.string().max(240).optional(),
});
export type ModTriggerEventSpec = z.infer<typeof ModTriggerEventSpec>;

/** The part of a mod that runs in the window, as its page in Settings shows it. */
export interface ModWindowView {
  file: string;
  /** Names the code and permissions there are now; approving names the one that was shown. */
  hash: string;
  /** A person approved it before, and since then its code or its permissions changed. */
  changed: boolean;
  /** Why this host has no window for it to run in; absent when it does. */
  unavailable?: string;
}

/** Something in a mod that its files as shown leave out. */
export interface ModNotShown {
  /** A file, or a folder ending in `/`; empty for all that didn't fit in the list. */
  path: string;
  files: number;
  /** Where a link leads. What is there isn't part of the mod, so a change to it isn't noticed. */
  leadsTo?: string;
}

/** What a person is asked to approve. */
export interface ModReview {
  /** Names all that is in the mod's folder. An approval says it back, and is for exactly that. */
  hash: string;
  /** A person approved it before, and since then it changed. */
  changed: boolean;
  /** It would run if it was approved: nobody turned it off. */
  on: boolean;
  notShown: ModNotShown[];
}

/** What a mod asks for that nobody agreed to yet. */
export interface ModNewAsks {
  permissions: ModPermission[];
  /** Tools of connected apps; `*` is any app, or all its tools. */
  apps: Array<{
    server: string;
    tools: string[];
    /** It can also change things there. */
    write?: boolean;
    /** `server` is a part of the name, or several with "or" between: one app that has it, or all that do. */
    matches?: 'one' | 'all';
  }>;
}

export interface ModView {
  id: string;
  /** The name to show: the user's when they renamed the mod, else the manifest's. */
  name: string;
  /** The manifest's name, present only when the user renamed the mod. */
  officialName?: string;
  description: string;
  /** The icon to draw: the user's pick when they chose one, else the manifest's. */
  icon?: string;
  /** The icon the user picked in Settings, overriding the manifest's; absent when they haven't. */
  customIcon?: string;
  /** The manifest's icon, present only when the user picked another one. */
  officialIcon?: string;
  version?: string;
  /** The repository it was installed from. */
  source?: ModSourceView;
  scope: ModScope;
  workspaceId?: string;
  workspaceName?: string;
  folderPath: string;
  /** It runs from a folder of the user's outside the mods folder, which removing it leaves alone. */
  linked?: boolean;
  /** Its folder is a git repository, which is never deleted. */
  repository?: boolean;
  groupId: string;
  enabled: boolean;
  /** Workspace IDs where this mod is enabled; absent means enabled for all workspaces. */
  enabledWorkspaces?: string[];
  approved: boolean;
  status: ModStatus;
  error?: string;
  errorCount: number;
  permissions: ModPermission[];
  /** Present when it asks for more than a person agreed to, which stops it. */
  newAsks?: ModNewAsks;
  /** Its changes run without asking until the app closes. */
  allowsChanges: boolean;
  /** Present while it waits for a person; `files` is what was read together with it. */
  review?: ModReview;
  mcp?: Record<string, string[]>;
  mcpSlots?: ModMcpSlotBindingView[];
  settings: ModSettingView[];
  /** Stored per-workspace setting overrides, keyed by workspace ID then setting key. */
  workspaceSettings?: Record<string, Record<string, ModSettingValue>>;
  secrets: ModSecretView[];
  hasHost: boolean;
  /** Present when the mod has a script for the window. */
  window?: ModWindowView;
  rpcMethods: string[];
  /** Those of `rpcMethods` that agents can't call. */
  peopleOnlyMethods?: string[];
  tools: string[];
  triggerEvents: ModTriggerEventSpec[];
  files: ModFile[];
}

export interface ModsView {
  mods: ModView[];
  groups: ModGroup[];
  /** Available workspaces that a mod can be scoped to. */
  workspaces: ModWorkspaceOption[];
  paused: boolean;
  userDir: string;
}

export const ModSetEnabledInput = z.object({
  id: ModId,
  enabled: z.boolean(),
});
export type ModSetEnabledInput = z.infer<typeof ModSetEnabledInput>;

export const ModAllowChangesInput = z.object({id: ModId, allow: z.boolean()});
export type ModAllowChangesInput = z.infer<typeof ModAllowChangesInput>;

/** A window script that should be running now. */
export interface ModWindowRun {
  id: string;
  name: string;
  /** Changes when it has to start again: other code, or a reload someone asked for. */
  run: string;
  hasHost: boolean;
  /** Its settings' values for all workspaces, or their defaults. */
  settings: Record<string, ModSettingValue>;
}

/** A window script itself, for showing it and for running it. */
export interface ModWindowCode {
  hash: string;
  text: string;
  /** As in `ModWindowRun`; null while it may not run. */
  run: string | null;
  /** What the script saved with `werk.storage`. */
  storage: Record<string, unknown>;
}

/** Saves one of a window script's values; without `value` it's deleted. */
export const ModWindowStoreInput = z.object({
  id: ModId,
  key: z.string().min(1).max(200),
  value: z.unknown().optional(),
});
export type ModWindowStoreInput = z.infer<typeof ModWindowStoreInput>;

export const ModSetWorkspacesInput = z.object({
  id: ModId,
  /** Workspace IDs where this mod is enabled, or `null` for all workspaces. */
  workspaceIds: z.array(z.string().min(1).max(120)).max(200).nullable(),
});
export type ModSetWorkspacesInput = z.infer<typeof ModSetWorkspacesInput>;

export const ModSetGroupInput = z.object({
  id: ModId,
  groupId: ModGroupId,
});
export type ModSetGroupInput = z.infer<typeof ModSetGroupInput>;

export const ModSetIconInput = z.object({
  id: ModId,
  /** A Lucide icon's kebab-case name, or null to go back to the manifest's icon. */
  icon: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/)
    .nullable(),
});
export type ModSetIconInput = z.infer<typeof ModSetIconInput>;

export const ModSetNameInput = z.object({
  id: ModId,
  /** The name to show on this machine, or null to go back to the manifest's name. */
  name: z.string().max(60).nullable(),
});
export type ModSetNameInput = z.infer<typeof ModSetNameInput>;

export const ModSlotKind = z.enum(['panel', 'rail', 'pill']);
export type ModSlotKind = z.infer<typeof ModSlotKind>;

export const ModSetSlotLabelInput = z.object({
  modId: ModId,
  kind: ModSlotKind,
  /** As long as the IDs mods register slots with. */
  slotId: z.string().min(1).max(80),
  /** The name to show on this machine; null goes back to the mod's, absent leaves it. Pills have none: their text is the mod's live status. */
  title: z.string().max(40).nullable().optional(),
  /** A Lucide icon's kebab-case name; null goes back to the mod's, absent leaves it. */
  icon: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/)
    .nullable()
    .optional(),
  /** Hides it on this machine (only pills, for now); absent leaves it. */
  hidden: z.boolean().optional(),
});
export type ModSetSlotLabelInput = z.infer<typeof ModSetSlotLabelInput>;

export const ModSetSecretsInput = z.object({
  id: ModId,
  /** Map of secret key -> new value (empty string clears the secret). */
  secrets: z.record(z.string(), z.string()),
});
export type ModSetSecretsInput = z.infer<typeof ModSetSecretsInput>;

export const ModSetSettingsInput = z.object({
  id: ModId,
  /** When set, saves or resets setting overrides for this workspace only. */
  workspaceId: z.string().min(1).max(120).optional(),
  /** Map of setting key -> new value (`null` resets the key to its global value or manifest default). */
  settings: z.record(z.string(), z.union([ModSettingValue, z.null()])),
});
export type ModSetSettingsInput = z.infer<typeof ModSetSettingsInput>;

export const ModCreateGroupInput = z.object({
  name: z.string().trim().min(1).max(60),
});
export type ModCreateGroupInput = z.infer<typeof ModCreateGroupInput>;

export const ModRenameGroupInput = z.object({
  id: ModGroupId,
  name: z.string().trim().min(1).max(60),
});
export type ModRenameGroupInput = z.infer<typeof ModRenameGroupInput>;

export const ModSetGroupEnabledInput = z.object({
  id: ModGroupId,
  enabled: z.boolean(),
});
export type ModSetGroupEnabledInput = z.infer<typeof ModSetGroupEnabledInput>;

/** Names one press of the user's, so what the mod asks for while handling it goes back to the window it came from. */
const ModPressId = z.string().min(1).max(64);

export const ModRpcInput = z.object({
  id: ModId,
  method: z.string().min(1).max(80),
  payload: z.unknown().optional(),
  workspaceId: z.string().min(1).max(120).optional(),
  /** Set by the window when the user's press makes this call; lets the mod run app actions while it handles it. */
  press: ModPressId.optional(),
});
export type ModRpcInput = z.infer<typeof ModRpcInput>;

/** Semantic tone for mod badges and status pills. */
export const ModUiTone = z.enum(['neutral', 'good', 'warn', 'bad']);
export type ModUiTone = z.infer<typeof ModUiTone>;

/** When a mod right/bottom panel tab should appear. */
export const ModPanelWhen = z.enum(['always', 'git', 'thread']);
export type ModPanelWhen = z.infer<typeof ModPanelWhen>;

/** A kind of conversation a mod panel can sit beside: a regular thread, or a bot's chat. */
export const ModPanelSurface = z.enum(['thread', 'bot']);
export type ModPanelSurface = z.infer<typeof ModPanelSurface>;

/** Where a panel shows when its mod doesn't say: bot chats are opt-in. */
export const DEFAULT_MOD_PANEL_SURFACES: readonly ModPanelSurface[] = [
  'thread',
];

/** Where a mod status pill can mount. */
export const ModStatusPillSlot = z.enum([
  'windowbar',
  'composer',
  'sidebar-footer',
  'bots',
]);
export type ModStatusPillSlot = z.infer<typeof ModStatusPillSlot>;

/** A tab contributed by an active mod to the right / bottom dockable panel. */
export interface ModPanelContribution {
  id: string;
  modId: string;
  modName: string;
  /** The user's name for the panel when they renamed it, else the mod's. */
  title: string;
  /** The mod's own title, present only when the user renamed the panel. */
  officialTitle?: string;
  icon?: string;
  /** The icon the user picked for the panel; absent when they haven't. */
  customIcon?: string;
  /** The mod's own icon, present only when the user picked another. */
  officialIcon?: string;
  badge?: string | number;
  order?: number;
  mode: 'view' | 'html';
  when?: ModPanelWhen;
  /** The conversations it shows beside; regular threads only when absent. A `railPage` panel ignores it. */
  surfaces?: ModPanelSurface[];
  /** When set, this right-sidebar panel scopes to this mod's named rail page. */
  railPage?: string;
  /** Changes when the mod starts or is reloaded, so an open panel draws again. */
  version?: number;
}

/** One compact action button rendered in the window bar beside a mod rail page's title. */
export interface ModRailHeaderAction {
  id: string;
  label: string;
  icon?: string;
  detail?: string;
  tone?: ModUiTone;
  rpcMethod: string;
  rpcPayload?: unknown;
}

/** One navigation item in a mod rail page's native left sidebar. */
export interface ModRailNavItem {
  id: string;
  label: string;
  subtitle?: string;
  icon?: string;
  badge?: string | number;
  tone?: ModUiTone;
  active?: boolean;
  collapsible?: boolean;
  collapsed?: boolean;
  children?: ModRailNavItem[];
  rpcMethod?: string;
  rpcPayload?: unknown;
}

/** One section in a mod rail page's native left sidebar. */
export interface ModRailNavSection {
  id: string;
  label?: string;
  collapsible?: boolean;
  collapsed?: boolean;
  items: ModRailNavItem[];
}

/** Declarative native left sidebar for a mod rail page. */
export interface ModRailNav {
  title?: string;
  searchPlaceholder?: string;
  headerActions?: ModRailHeaderAction[];
  sections: ModRailNavSection[];
}

/** Left sidebar configuration for a full-page mod rail view. */
export type ModRailSidebar =
  | {mode: 'nav'; nav: ModRailNav}
  | {mode: 'view' | 'html'; title?: string};

/** A full page contributed by an active mod to the left App Rail. */
export interface ModRailContribution {
  id: string;
  modId: string;
  modName: string;
  /** The user's name for the page when they renamed it, else the mod's. */
  title: string;
  /** The mod's own title, present only when the user renamed the page. */
  officialTitle?: string;
  icon?: string;
  /** The icon the user picked for the page; absent when they haven't. */
  customIcon?: string;
  /** The mod's own icon, present only when the user picked another. */
  officialIcon?: string;
  badge?: string | number;
  order?: number;
  mode: 'view' | 'html';
  /** Optional left sidebar shown in Werk's native sidebar column while this rail page is active. */
  leftSidebar?: ModRailSidebar;
  /** Optional compact actions rendered in the top windowbar beside the page title. */
  headerActions?: ModRailHeaderAction[];
  /** Optional native Werk thread currently bound to this rail page. */
  activeThread?: {threadId: string};
  /** Changes when the mod starts or is reloaded, so an open page draws again. */
  version?: number;
}

/** A thread-scoped artefact tab contributed by an active mod (New artefact page + center tab strip + split with chat). */
export interface ModArtifactContribution {
  id: string;
  modId: string;
  modName: string;
  title: string;
  description?: string;
  icon?: string;
  order?: number;
  mode: 'view' | 'html';
  when?: ModPanelWhen;
  /** Changes when the mod starts or is reloaded, so an open artefact tab draws again. */
  version?: number;
}

/** A command contributed by an active mod to the Command Palette (Cmd+K). */
export interface ModCommandContribution {
  id: string;
  modId: string;
  modName: string;
  title: string;
  subtitle?: string;
  icon?: string;
  group?: string;
}

/** A compact badge contributed by an active mod to a thread row in the sidebar. */
export interface ModThreadBadgeContribution {
  id: string;
  modId: string;
  threadId: string;
  label: string;
  icon?: string;
  tone?: ModUiTone;
  tooltip?: string;
}

/** An item contributed by an active mod to one of the app's menus. */
export interface ModMenuContribution {
  id: string;
  modId: string;
  modName: string;
  label: string;
  icon?: string;
}

/** A compact status pill contributed by an active mod to the window bar, composer, sidebar footer, or Bots page. */
export interface ModStatusPillContribution {
  id: string;
  modId: string;
  modName: string;
  slot: ModStatusPillSlot;
  label: string;
  detail?: string;
  icon?: string;
  /** The icon the user picked for the pill; absent when they haven't. */
  customIcon?: string;
  /** The mod's own icon, present only when the user picked another. */
  officialIcon?: string;
  /** The user hid the pill: it's listed in the mod's settings but not drawn. */
  hidden?: boolean;
  tone?: ModUiTone;
  /** Only shown when this workspace is active; in every enabled workspace when absent. */
  workspaceId?: string;
  rpcMethod?: string;
  rpcPayload?: unknown;
}

/** A message with an optional button, contributed by an active mod above the message box. */
export interface ModComposerBannerContribution {
  id: string;
  modId: string;
  modName: string;
  text: string;
  detail?: string;
  icon?: string;
  tone: ModUiTone;
  /** Only shown in this thread; in every thread when absent. */
  threadId?: string;
  /** Only shown in this workspace; in every enabled workspace when absent. */
  workspaceId?: string;
  action?: {label: string; rpcMethod: string; rpcPayload?: unknown};
}

/** Snapshot of all UI contributions currently registered by active mods. */
export interface ModUiSnapshot {
  /** Active mods allowed to open local tools in the signed-in browser. */
  browserOpenModIds?: string[];
  /** Per-mod workspace allowlist for active mods restricted to specific workspaces (absent = all workspaces). */
  enabledWorkspaces?: Record<string, string[]>;
  panels: ModPanelContribution[];
  railPages: ModRailContribution[];
  artifacts?: ModArtifactContribution[];
  commands: ModCommandContribution[];
  threadBadges: ModThreadBadgeContribution[];
  threadMenus: ModMenuContribution[];
  workspaceMenus: ModMenuContribution[];
  worktreeMenus: ModMenuContribution[];
  sourceControlMenus: ModMenuContribution[];
  statusPills: ModStatusPillContribution[];
  composerBanners: ModComposerBannerContribution[];
}

/** Active UI context passed from the renderer when rendering a mod slot or running a mod UI action. */
export const ModRenderContext = z.object({
  threadId: z.string().optional(),
  workspaceId: z.string().optional(),
  /** @deprecated Legacy alias for workspaceId; accepted for backwards compatibility with older mods. */
  projectId: z.string().optional(),
  workspacePath: z.string().optional(),
  branch: z.string().optional(),
  params: z.record(z.string(), z.unknown()).optional(),
});
export type ModRenderContext = z.infer<typeof ModRenderContext>;

export const ModUiRenderInput = z.object({
  modId: ModId,
  kind: z.enum(['panel', 'rail', 'artifact', 'rail-sidebar']),
  slotId: z.string().min(1).max(80),
  context: ModRenderContext.optional(),
});
export type ModUiRenderInput = z.infer<typeof ModUiRenderInput>;

export type ModUiRenderResult =
  | {kind: 'view'; view: ShowViewInput}
  | {kind: 'html'; html: string; url?: string};

export const ModUiActionInput = z.object({
  modId: ModId,
  kind: z.enum([
    'command',
    'thread-menu',
    'workspace-menu',
    'worktree-menu',
    'source-control-menu',
  ]),
  itemId: z.string().min(1).max(80),
  context: ModRenderContext.optional(),
  /** As `ModRpcInput.press`. */
  press: ModPressId.optional(),
});
export type ModUiActionInput = z.infer<typeof ModUiActionInput>;

export const ModUiErrorInput = z.object({
  id: ModId,
  message: z.string().min(1).max(2000),
});
export type ModUiErrorInput = z.infer<typeof ModUiErrorInput>;

/** A new thread a mod asked to have written for the user: the place whose new-thread page opens, and its text. */
export interface ModThreadDraft {
  modName: string;
  workspaceId: string;
  worktreeId: string | null;
  placement: 'local' | 'cloud';
  prompt: string;
}

/** Live event pushed by an active host mod via `ctx.emit(event, data)`. */
export interface ModEventPayload {
  modId: string;
  event: string;
  data?: unknown;
}

export type ModNotifyTone = 'info' | 'done' | 'warn' | 'error';

/** The window's answer to a `run-app-action` effect. */
export const ModAppActionResultInput = z.object({
  requestId: z.string().min(1).max(64),
  ok: z.boolean(),
  reason: z.string().max(500).optional(),
});
export type ModAppActionResultInput = z.infer<typeof ModAppActionResultInput>;

/** A one-shot UI effect requested by an active mod (toast notification or navigation). */
export type ModUiEffect =
  | {
      /** Only the window that made this press answers, with `modsAppActionResult`. */
      kind: 'run-app-action';
      modId: string;
      modName: string;
      press: string;
      requestId: string;
      action: ModAppActionId;
    }
  | {
      kind: 'notify';
      modId: string;
      modName: string;
      id?: string;
      title: string;
      detail?: string;
      tone: ModNotifyTone;
      durationMs?: number;
      action?: {label: string; rpcMethod: string; rpcPayload?: unknown};
    }
  | {
      kind: 'open-thread';
      modId: string;
      modName: string;
      threadId: string;
    }
  | {
      kind: 'open-file';
      modId: string;
      modName: string;
      path: string;
      line?: number;
      column?: number;
    }
  | {
      kind: 'open-panel';
      modId: string;
      modName: string;
      panelId: string;
    }
  | {
      kind: 'close-panel';
      modId: string;
      modName: string;
    }
  | {
      kind: 'open-rail';
      modId: string;
      modName: string;
      pageId: string;
    }
  | {
      kind: 'open-rail-thread';
      modId: string;
      modName: string;
      pageId: string;
      threadId: string | null;
    }
  | {
      kind: 'open-artifact';
      modId: string;
      modName: string;
      artifactId: string;
      title?: string;
      instanceKey?: string;
      params?: Record<string, unknown>;
      split?: boolean;
    }
  | {
      kind: 'open-external';
      modId: string;
      modName: string;
      url: string;
    }
  | {
      kind: 'dismiss-prompt';
      modId: string;
      modName: string;
      requestId: string;
    };

export interface ModPickOptionView {
  value: string;
  label: string;
  description?: string;
}

/** An interactive modal prompt requested by a mod while handling a user action. */
export type ModPromptRequest =
  | {
      requestId: string;
      modId: string;
      modName: string;
      kind: 'confirm';
      title: string;
      message?: string;
      confirmLabel?: string;
      cancelLabel?: string;
      destructive?: boolean;
    }
  | {
      requestId: string;
      modId: string;
      modName: string;
      kind: 'pick';
      title: string;
      message?: string;
      placeholder?: string;
      options: ModPickOptionView[];
    }
  | {
      requestId: string;
      modId: string;
      modName: string;
      kind: 'prompt';
      title: string;
      message?: string;
      placeholder?: string;
      defaultValue?: string;
      confirmLabel?: string;
    };

export const ModPromptResponseInput = z.object({
  requestId: z.string().min(1).max(120),
  cancelled: z.boolean(),
  value: z.union([z.string().max(10_000), z.boolean()]).optional(),
});
export type ModPromptResponseInput = z.infer<typeof ModPromptResponseInput>;

/** File extension for exported mod bundles (ZIP archive with manifest + mod files). */
export const MOD_BUNDLE_EXTENSION = 'werkmod';

/** Maximum compressed or uncompressed size of a .werkmod bundle (25 MiB). */
export const MOD_BUNDLE_MAX_BYTES = 25 * 1024 * 1024;

export const ModExportInput = z.object({
  modIds: z.array(ModId).min(1).max(100),
  includeSettings: z.boolean().optional(),
});
export type ModExportInput = z.infer<typeof ModExportInput>;

export interface ModExportResult {
  /** Saved file path, or null when the user cancelled the save dialog. */
  path: string | null;
  count: number;
}

export type ModImportMcpState =
  | 'connected'
  | 'idle'
  | 'needs-auth'
  | 'not-configured'
  | 'disabled'
  | 'error';

export interface ModImportMcpPreflight {
  server: string;
  label: string;
  tools: string[];
  state: ModImportMcpState;
}

export type ModImportConflict =
  | {kind: 'identical'}
  /** The same files are installed, but not yet from this commit of the repository. */
  | {kind: 'connect'}
  | {
      kind: 'replace';
      changedFilesCount: number;
      totalFilesCount: number;
    }
  | {
      kind: 'workspace-shadow';
      workspaceName: string;
    };

export interface ModImportSkipped {
  path: string;
  why: string;
}

/** The repository mods in an import come from, and where in it. */
export interface ModImportSource {
  /** "owner/repo" */
  name: string;
  /** "v1.2.0", or "main at 1a2b3c4". */
  at: string;
  follows: ModFollows;
  /** To read this exact commit on the web. */
  page?: string;
}

/** What an installed mod gets updates from: the newest release, the tip of a branch, or none as it stays at one commit. */
export type ModFollows = 'releases' | 'branch' | 'fixed';

/** Where an installed mod came from. */
export interface ModSourceView extends ModImportSource {
  checkedAt?: string;
  /** What the last check found, as in `at`. */
  update?: string;
  /** The code in its folder isn't what was installed any more. */
  edited: boolean;
  /** Why the check the user asked for found out nothing. */
  problem?: string;
}

export const ModSourceInput = z.object({
  /** `owner/repo`, a link, or a git address, each with `@ref` or without. */
  source: z.string().trim().min(1).max(2000),
});
export type ModSourceInput = z.infer<typeof ModSourceInput>;

export interface ModImportPreviewItem {
  id: string;
  name: string;
  description: string;
  icon?: string;
  groupName: string;
  permissions: ModPermission[];
  newPermissions?: ModPermission[];
  mcp?: ModImportMcpPreflight[];
  secrets?: ModSecretSpec[];
  settings?: Record<string, ModSettingValue>;
  conflict?: ModImportConflict;
  files: ModFile[];
  notShown: ModNotShown[];
  version?: string;
  /** Of the one it replaces. */
  installedVersion?: string;
  /** What its changelog says about the versions since the installed one. */
  whatsNew?: string;
  /** The installed one's files were changed after it was installed. They are kept beside it. */
  edited?: boolean;
  /** Mods it needs that are neither here nor installed. */
  needs?: ModRequirement[];
  /** Why it can't be added. */
  blocked?: string;
}

export interface ModImportPreview {
  /** The repository, when it isn't a file. */
  source?: ModImportSource;
  skipped?: ModImportSkipped[];
  token: string;
  filename: string;
  exportedAt: string;
  mods: ModImportPreviewItem[];
}

export const ModOpenImportInput = z
  .object({
    /** Optional base64-encoded .werkmod bytes (used for drag-and-drop); when omitted, opens the native file picker. */
    base64: z.string().min(1).max(36_000_000).optional(),
    filename: z.string().min(1).max(260).optional(),
  })
  .optional();
export type ModOpenImportInput = z.infer<typeof ModOpenImportInput>;

export const ModApplyImportInput = z.object({
  token: z.string().min(1).max(120),
  items: z
    .array(
      z.object({
        id: ModId,
        enable: z.boolean(),
      }),
    )
    .min(1)
    .max(100),
});
export type ModApplyImportInput = z.infer<typeof ModApplyImportInput>;

export interface ModApplyImportResult {
  view: ModsView;
  importedCount: number;
  enabledCount: number;
  /** Number of mods the user asked to enable that stayed off because a required secret is not yet set. */
  needsSetupCount: number;
}
