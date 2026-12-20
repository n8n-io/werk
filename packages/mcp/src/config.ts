import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {writeFileAtomic} from '@n8n-loop/core';
import {
  McpConfigFile,
  McpServerConfig,
  McpServerName,
} from '@n8n-loop/protocol';
import {APP_DATA_DIR} from '@n8n-loop/protocol/constants';

let migrated = false;

/**
 * Where n8n Werk keeps user-wide files, `~/.n8n-loop`. `N8N_LOOP_HOME` (or the older `ROKURA_HOME`) moves it, e.g.
 * for tests. The folder from when the app was called Rokura, `~/.rokura`, moves there once.
 */
export function loopHome(): string {
  const set = process.env.N8N_LOOP_HOME || process.env.ROKURA_HOME;
  if (set) return set;
  const dir = path.join(os.homedir(), APP_DATA_DIR);

  if (!migrated) {
    migrated = true;
    const legacy = path.join(os.homedir(), '.rokura');

    if (!existsSync(dir) && existsSync(legacy)) {
      try {
        renameSync(legacy, dir);
      } catch {
        return legacy;
      }
    }
  }

  return !existsSync(dir) && existsSync(path.join(os.homedir(), '.rokura'))
    ? path.join(os.homedir(), '.rokura')
    : dir;
}

export function globalMcpFile(): string {
  return path.join(loopHome(), 'mcp.json');
}

export interface McpFile {
  file: string;
  /** The valid entries, by name. */
  servers: Record<string, McpServerConfig>;
  error?: string;
}

export function readMcpFile(file: string): McpFile {
  return parseMcpFile(
    file,
    existsSync(file) ? readFileSync(file, 'utf8') : undefined,
  );
}

/** A config's servers from its text; `file` names where it came from. No text: no servers. */
export function parseMcpFile(file: string, text: string | undefined): McpFile {
  const empty: McpFile = {file, servers: {}};

  if (text === undefined) return empty;
  let raw: unknown;

  try {
    raw = JSON.parse(text);
  } catch (err) {
    return {...empty, error: `Not valid JSON: ${(err as Error).message}`};
  }

  const parsed = McpConfigFile.safeParse(raw);
  if (!parsed.success)
    return {...empty, error: 'Expected an object with "mcpServers".'};

  const servers: Record<string, McpServerConfig> = {};
  const problems: string[] = [];

  for (const [name, value] of Object.entries(parsed.data.mcpServers)) {
    const validName = McpServerName.safeParse(name);
    const config = McpServerConfig.safeParse(value);
    if (!validName.success)
      problems.push(`"${name}": ${validName.error.issues[0]?.message}`);
    else if (!config.success)
      problems.push(`"${name}": ${config.error.issues[0]?.message}`);
    else servers[name] = config.data;
  }

  return {
    file,
    servers,
    error: problems.length > 0 ? problems.join('; ') : undefined,
  };
}

/** Rewrites a file's `mcpServers`, keeping everything else in it. */
export function updateMcpFile(
  file: string,
  update: (servers: Record<string, unknown>) => void,
): void {
  let data: Record<string, unknown> = {};

  if (existsSync(file)) {
    try {
      data = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      throw new Error(`${file} isn't valid JSON. Fix or delete it first.`);
    }

    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error(`${file} isn't a JSON object.`);
  }

  const servers =
    data.mcpServers && typeof data.mcpServers === 'object'
      ? (data.mcpServers as Record<string, unknown>)
      : {};

  update(servers);
  mkdirSync(path.dirname(file), {recursive: true});
  // Replaced whole so a crash can't truncate it; a file that's there keeps its mode (a project's may be shared).
  writeFileAtomic(
    file,
    `${JSON.stringify({...data, mcpServers: servers}, null, 2)}\n`,
    existsSync(file) ? statSync(file).mode & 0o777 : 0o644,
  );
}

export interface ResolvedServer {
  name: string;
  config: McpServerConfig;
  disabled: boolean;
}

/** The servers a config file defines. */
export function fileServers(file: McpFile): ResolvedServer[] {
  return Object.entries(file.servers).map(([name, config]) => ({
    name,
    config,
    disabled: Boolean(config.disabled),
  }));
}

const VAR = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Fills `${NAME}` in every value of a config, or lists the names nothing provides. */
export function expandConfig(
  config: McpServerConfig,
  lookup: (name: string) => string | undefined,
): {config: McpServerConfig; missing: string[]} {
  const missing = new Set<string>();
  const fill = (s: string) =>
    s.replace(VAR, (_, name: string) => {
      const value = lookup(name);
      if (value === undefined) missing.add(name);

      return value ?? '';
    });

  const fillAll = (vars?: Record<string, string>) =>
    vars &&
    Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, fill(v)]));

  const expanded: McpServerConfig = {
    ...config,
    command: config.command && fill(config.command),
    args: config.args?.map(fill),
    env: fillAll(config.env),
    url: config.url && fill(config.url),
    headers: fillAll(config.headers),
  };

  return {config: expanded, missing: [...missing]};
}

export function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
