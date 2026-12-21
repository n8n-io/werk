import {z} from 'zod';

/** The other coding agents n8n Werk can bring a setup over from. */
export const ImportAppId = z.enum([
  'claude-code',
  'claude-desktop',
  'codex',
  'cursor',
  'vscode',
  'windsurf',
  'kiro',
  'gemini-cli',
  'opencode',
]);
export type ImportAppId = z.infer<typeof ImportAppId>;

/** One of those agents, found on this computer. */
export interface ImportApp {
  id: ImportAppId;
  name: string;
}

/** One thing that can be imported: an MCP server, a folder to open as a project, or a skill. */
export interface ImportItem {
  /** Names it within its kind, for `ImportSelection`. */
  id: string;
  name: string;
  /** Every app it was found in. */
  from: ImportAppId[];
  /** A folder, for projects. */
  path?: string;
  /** Unix ms timestamp of the latest local activity, for projects. */
  lastActiveAt?: number;
  /** n8n Werk already has it: listed so the user sees it was found, never imported again. */
  existing?: true;
}

/**
 * What the other agents on this computer have. Anything already in n8n Werk (a server of the same name, a folder that
 * is already a project, a skill of the same name) is marked `existing`. Secrets are never part of it.
 */
export interface ImportScan {
  /** The agents found, including ones with nothing to bring over. */
  apps: ImportApp[];
  connections: ImportItem[];
  projects: ImportItem[];
  skills: ImportItem[];
}

const Ids = z.array(z.string().min(1).max(4096)).max(1000);

/** The items to import, by id, as a scan listed them. */
export const ImportSelection = z.strictObject({
  connections: Ids,
  projects: Ids,
  skills: Ids,
});
export type ImportSelection = z.infer<typeof ImportSelection>;

/** How many of each were imported, and what couldn't be. */
export interface ImportResult {
  connections: number;
  projects: number;
  skills: number;
  /** One line per item that failed, for the user. */
  problems: string[];
}
