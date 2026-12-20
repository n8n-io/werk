import {createHash} from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {writeFileAtomic} from '@n8n-werk/core';
import {
  McpConfigFile,
  McpServerConfig,
  McpServerName,
} from '@n8n-werk/protocol';
import {APP_DATA_DIR, LEGACY_APP_DATA_DIR} from '@n8n-werk/protocol/constants';

let migrated = false;

function isRealDir(p: string): boolean {
  try {
    const s = lstatSync(p);

    return s.isDirectory() && !s.isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Where n8n Werk keeps user-wide files: `~/.n8n-werk`. An existing `~/.n8n-loop` moves there once and leaves a
 * backward symlink `~/.n8n-loop -> ~/.n8n-werk` so external scripts never break; if the rename fails, `~/.n8n-loop`
 * keeps being used. `N8N_WERK_HOME` / `N8N_LOOP_HOME` / `ROKURA_HOME` moves it, e.g. for tests. A legacy `~/.rokura`
 * folder moves to `~/.n8n-werk` once when neither newer folder exists.
 */
export function loopHome(): string {
  const set =
    process.env.N8N_WERK_HOME ||
    process.env.N8N_LOOP_HOME ||
    process.env.ROKURA_HOME;

  if (set) return set;
  const home = os.homedir();
  const werkDir = path.join(home, APP_DATA_DIR);
  if (existsSync(werkDir)) return werkDir;

  const loopDir = path.join(home, LEGACY_APP_DATA_DIR);
  const rokuraDir = path.join(home, '.rokura');

  if (!migrated) {
    migrated = true;

    if (isRealDir(loopDir)) {
      try {
        renameSync(loopDir, werkDir);

        try {
          symlinkSync(werkDir, loopDir);
        } catch {
          // Best-effort backward symlink.
        }

        return werkDir;
      } catch {
        return loopDir;
      }
    }

    if (isRealDir(rokuraDir)) {
      try {
        renameSync(rokuraDir, werkDir);

        return werkDir;
      } catch {
        return rokuraDir;
      }
    }
  }

  if (existsSync(loopDir)) return loopDir;

  return !existsSync(werkDir) && existsSync(rokuraDir) ? rokuraDir : werkDir;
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

// Normalize at connection time so previously saved instance URLs work too.
export function n8nInstanceUrl(value: string): string {
  const base = value
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/mcp-server\/http$/, '');

  if (/^[a-z0-9-]+\.app\.n8n\.cloud(?:\/|$)/i.test(base))
    return 'https://' + base;
  const local = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i;

  return local.test(base) ? 'http://' + base : base;
}

/** Fills `${NAME}` in every value of a config, or lists the names nothing provides. */
export function expandConfig(
  config: McpServerConfig,
  lookup: (name: string) => string | undefined,
): {config: McpServerConfig; missing: string[]} {
  const missing = new Set<string>();
  const fill = (s: string, isUrl = false) =>
    s.replace(VAR, (_, name: string) => {
      const value = lookup(name);
      if (value === undefined) missing.add(name);

      if (isUrl && name === 'N8N_INSTANCE_URL' && value) {
        return n8nInstanceUrl(value);
      }

      return value ?? '';
    });

  const fillAll = (vars?: Record<string, string>) =>
    vars &&
    Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, fill(v)]));

  const expanded: McpServerConfig = {
    ...config,
    command: config.command && fill(config.command),
    args: config.args?.map(arg => fill(arg)),
    env: fillAll(config.env),
    url: config.url && fill(config.url, true),
    headers: fillAll(config.headers),
  };

  return {config: expanded, missing: [...missing]};
}

export function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
