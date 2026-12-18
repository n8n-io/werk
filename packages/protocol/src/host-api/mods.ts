import {z} from 'zod';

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

/** Capabilities a mod declares in `mod.json`, shown in plain language in Settings and review cards. */
export const ModPermission = z.enum([
  'threads.events',
  'threads.deliver',
  'threads.approvals',
  'threads.attachments',
  'bots.read',
  'bots.events',
  'bots.prompt',
  'models.transcribe',
  'desktop.renderHtml',
  'network',
]);
export type ModPermission = z.infer<typeof ModPermission>;

/** Shape of a mod's `mod.json` manifest on disk. */
export const ModManifest = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  name: z.string().min(1).max(80),
  description: z.string().min(1).max(240),
  icon: z.string().max(40).optional(),
  group: z.string().min(1).max(60).optional(),
  host: z.string().min(1).max(120).optional(),
  ui: z.string().min(1).max(120).optional(),
  secrets: z.array(ModSecretSpec).max(20).optional(),
  permissions: z.array(ModPermission).max(20).optional(),
});
export type ModManifest = z.infer<typeof ModManifest>;

export const ModGroupId = z.string().min(1).max(64);
export const ModId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

export interface ModGroup {
  id: string;
  name: string;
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

export interface ModView {
  id: string;
  name: string;
  description: string;
  icon?: string;
  scope: ModScope;
  workspaceId?: string;
  workspaceName?: string;
  folderPath: string;
  groupId: string;
  enabled: boolean;
  approved: boolean;
  status: ModStatus;
  error?: string;
  errorCount: number;
  permissions: ModPermission[];
  secrets: ModSecretView[];
  hasHost: boolean;
  hasUi: boolean;
  rpcMethods: string[];
  files: ModFile[];
}

export interface ModsView {
  mods: ModView[];
  groups: ModGroup[];
  paused: boolean;
  userDir: string;
}

export const ModSetEnabledInput = z.object({
  id: ModId,
  enabled: z.boolean(),
});
export type ModSetEnabledInput = z.infer<typeof ModSetEnabledInput>;

export const ModSetGroupInput = z.object({
  id: ModId,
  groupId: ModGroupId,
});
export type ModSetGroupInput = z.infer<typeof ModSetGroupInput>;

export const ModSetSecretsInput = z.object({
  id: ModId,
  /** Map of secret key -> new value (empty string clears the secret). */
  secrets: z.record(z.string(), z.string()),
});
export type ModSetSecretsInput = z.infer<typeof ModSetSecretsInput>;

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

export const ModRpcInput = z.object({
  id: ModId,
  method: z.string().min(1).max(80),
  payload: z.unknown().optional(),
});
export type ModRpcInput = z.infer<typeof ModRpcInput>;
