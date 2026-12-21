import {readdirSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import type {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';

import {parseSkill} from '@n8n-werk/core';
import {
  McpSecretName,
  McpServerConfig,
  McpServerName,
} from '@n8n-werk/protocol';
import type {ImportApp, ImportAppId} from '@n8n-werk/protocol/host-api/imports';
import {parse as parseToml} from 'smol-toml';

import {parseJsonc} from './jsonc';
import {findSecrets} from './secret-scan';

/** An MCP server another agent has, in n8n Werk's own config shape. Secrets are still inline. */
export interface FoundServer {
  name: string;
  config: McpServerConfig;
  from: ImportAppId[];
  /** n8n Werk has a server of this name already. */
  existing: boolean;
}

interface FoundProject {
  /** The folder, as the file system spells it. */
  path: string;
  from: ImportAppId[];
  /** The folder is a project's source already. */
  existing: boolean;
  /** Unix ms timestamp of the latest local activity. */
  lastActiveAt?: number;
}

interface FoundSkill {
  /** Its folder's name, which is also the folder it is copied to. */
  name: string;
  dir: string;
  from: ImportAppId[];
  /** `~/.agents/skills` has a skill of this name already. */
  existing: boolean;
}

export interface FoundSetup {
  apps: ImportApp[];
  servers: FoundServer[];
  projects: FoundProject[];
  skills: FoundSkill[];
}

/** What n8n Werk already has, so a scan can tell what is new. */
export interface Existing {
  /** MCP server names. */
  servers: readonly string[];
  /** Folders that are already a project's source. */
  folders: readonly string[];
}

/** What one agent has, as its files give it. */
interface AppSetup {
  servers: Record<string, unknown>;
  /** How its server entries are written. */
  dialect: Dialect;
  projects: string[];
  skillDirs: string[];
}

type Dialect = 'standard' | 'codex' | 'opencode';
type Json = Record<string, unknown>;

const isObject = (v: unknown): v is Json =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const exists = (file: string) => {
  try {
    return statSync(file, {throwIfNoEntry: false});
  } catch {
    return undefined;
  }
};

/** A file's text, or undefined when it can't be read. */
function read(file: string): string | undefined {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
}

/** An object from a file a person may have edited by hand; undefined when missing or broken. */
function readObject(
  file: string,
  parse: (text: string) => unknown = JSON.parse,
): Json | undefined {
  const text = read(file);
  if (text === undefined) return undefined;

  try {
    const value = parse(text);

    return isObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

const strings = (v: unknown): Record<string, string> | undefined => {
  if (!isObject(v)) return undefined;

  const out = Object.fromEntries(
    Object.entries(v).filter(
      (e): e is [string, string] => typeof e[1] === 'string',
    ),
  );

  return Object.keys(out).length > 0 ? out : undefined;
};

const list = (v: unknown): string[] | undefined =>
  Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string')
    ? v
    : undefined;

const text = (v: unknown): string | undefined =>
  typeof v === 'string' && v.trim() ? v : undefined;

/** One server entry in n8n Werk's shape, or undefined when it isn't a usable server. */
function toConfig(
  entry: unknown,
  dialect: Dialect,
  home: string,
): McpServerConfig | undefined {
  if (!isObject(entry)) return undefined;
  let draft: Json;

  if (dialect === 'opencode') {
    // `command` is the program and its arguments together; `{env:NAME}` reads the environment.
    const command = list(entry.command);

    draft = {
      command: command?.[0],
      args: command && command.length > 1 ? command.slice(1) : undefined,
      env: strings(entry.environment),
      url: text(entry.url),
      headers: strings(entry.headers),
      disabled: entry.enabled === false ? true : undefined,
    };
  } else if (dialect === 'codex') {
    const headers = {
      ...strings(entry.http_headers),
      // Headers whose value Codex reads from an environment variable.
      ...Object.fromEntries(
        Object.entries(strings(entry.env_http_headers) ?? {}).map(
          ([header, name]) => [header, `\${${name}}`],
        ),
      ),
      ...(text(entry.bearer_token_env_var)
        ? {Authorization: `Bearer \${${entry.bearer_token_env_var as string}}`}
        : {}),
    };

    draft = {
      command: text(entry.command),
      args: list(entry.args),
      env: strings(entry.env),
      url: text(entry.url),
      headers: Object.keys(headers).length > 0 ? headers : undefined,
      disabled: entry.enabled === false ? true : undefined,
    };
  } else {
    draft = {
      command: text(entry.command),
      args: list(entry.args),
      env: strings(entry.env),
      url: text(entry.url) ?? text(entry.serverUrl) ?? text(entry.httpUrl),
      headers: strings(entry.headers),
      disabled: entry.disabled === true ? true : undefined,
    };
  }

  // The other agents' ways of reading the environment and the home folder, in n8n Werk's `${NAME}` form.
  const translated = JSON.parse(
    JSON.stringify(draft, (_, v) =>
      typeof v === 'string'
        ? v
            .replaceAll(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}')
            .replaceAll(/\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}')
            .replaceAll('${userHome}', home)
        : v,
    ),
  );

  const parsed = McpServerConfig.safeParse(translated);

  return parsed.success ? parsed.data : undefined;
}

/** A name n8n Werk accepts for a server, as close to the original as it allows; undefined when nothing is left. */
function serverName(name: string): string | undefined {
  const clean = name
    .trim()
    .replaceAll(/[^A-Za-z0-9_-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 40);

  return McpServerName.safeParse(clean).success ? clean : undefined;
}

/** `LANG_TRACER_TOKEN` from "lang-tracer token": a name a secret can have. */
export function secretName(words: string): string {
  const name = words
    .toUpperCase()
    .replaceAll(/[^A-Z0-9]+/g, '_')
    .replaceAll(/^_+|_+$/g, '')
    .slice(0, 100);

  return /^[A-Z_]/.test(name) ? name : `MCP_${name}`.slice(0, 100);
}

const SECRET_WORDS = /key|token|secret|password|passwd|credential|auth|cookie/i;
/** "Bearer abc": the scheme stays in the config, only what follows it is secret. */
const SCHEME = /^(Bearer|Basic|Token)\s+(?=\S)/i;

/**
 * A server's config with the secrets in its `env` and `headers` taken out: each becomes a `${NAME}` placeholder, and
 * the values come back by name to save apart from the config. A value is a secret when its variable or header is named
 * like one, or it looks like a credential. What is already a placeholder stays.
 */
export function liftSecrets(
  server: string,
  config: McpServerConfig,
): {config: McpServerConfig; secrets: Record<string, string>} {
  const secrets: Record<string, string> = {};

  const lift = (
    values: Record<string, string> | undefined,
    nameFor: (key: string) => string,
  ) =>
    values &&
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => {
        const scheme = SCHEME.exec(value)?.[0] ?? '';
        const secret = value.slice(scheme.length);

        if (
          !secret.trim() ||
          value.includes('${') ||
          !(SECRET_WORDS.test(key) || findSecrets(`${key}=${value}`).length > 0)
        )
          return [key, value];

        let name = nameFor(key);
        // Two values that would share a name, e.g. headers differing only in punctuation.
        while (Object.hasOwn(secrets, name) && secrets[name] !== secret)
          name = `${name}_2`.slice(0, 100);
        secrets[name] = secret;

        return [key, `${scheme}\${${name}}`];
      }),
    );

  const env = lift(config.env, key =>
    McpSecretName.safeParse(key).success ? key : secretName(`${server}_${key}`),
  );

  const headers = lift(config.headers, key =>
    secretName(`${server}_${/^authorization$/i.test(key) ? 'token' : key}`),
  );

  return {
    config: {...config, ...(env && {env}), ...(headers && {headers})},
    secrets,
  };
}

/** The folders a `file://` workspace was opened on, from a VS Code-style `workspaceStorage` folder. */
function vscodeWorkspaces(storage: string): string[] {
  let entries: string[];

  try {
    entries = readdirSync(storage);
  } catch {
    return [];
  }

  return entries.flatMap(entry => {
    const folder = readObject(
      path.join(storage, entry, 'workspace.json'),
    )?.folder;

    // Remote and virtual workspaces have other schemes.
    if (typeof folder !== 'string' || !folder.startsWith('file://')) return [];

    try {
      return [fileURLToPath(folder)];
    } catch {
      return [];
    }
  });
}

/** Where an Electron/VS Code-style desktop app keeps its user data on each platform. */
function appUserData(
  home: string,
  platform: NodeJS.Platform,
  product: string,
): string {
  if (platform === 'darwin')
    return path.join(home, 'Library', 'Application Support', product);
  if (platform === 'win32')
    return path.join(home, 'AppData', 'Roaming', product);

  return path.join(home, '.config', product);
}

/** Merges MCP server maps from VS Code's user config, `~/.vscode/mcp.json`, Cline, and Roo Code. */
function readVscodeServers(home: string, vscodeData: string): Json {
  const sources: Array<[string, 'servers' | 'mcpServers']> = [
    [path.join(vscodeData, 'User', 'mcp.json'), 'servers'],
    [path.join(home, '.vscode', 'mcp.json'), 'servers'],
    [path.join(home, '.vscode', 'mcp.json'), 'mcpServers'],
    [
      path.join(
        vscodeData,
        'User',
        'globalStorage',
        'saoudrizwan.claude-dev',
        'settings',
        'cline_mcp_settings.json',
      ),
      'mcpServers',
    ],
    [
      path.join(
        vscodeData,
        'User',
        'globalStorage',
        'rooveterinaryinc.roo-cline',
        'settings',
        'mcp_settings.json',
      ),
      'mcpServers',
    ],
  ];

  const merged: Json = {};

  for (const [file, key] of sources) {
    const map = readObject(file, parseJsonc)?.[key];
    if (!isObject(map)) continue;

    for (const [name, entry] of Object.entries(map)) {
      if (!Object.hasOwn(merged, name)) merged[name] = entry;
    }
  }

  return merged;
}

interface SqliteModule {
  DatabaseSync: typeof DatabaseSync;
}

/** Loads Node's built-in SQLite module when the runtime provides it; undefined otherwise. */
function loadSqlite(): SqliteModule | undefined {
  try {
    const mod = process.getBuiltinModule?.('node:sqlite') as
      | Partial<SqliteModule>
      | undefined;

    return typeof mod?.DatabaseSync === 'function'
      ? (mod as SqliteModule)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The project folders opencode knows about: rows in its SQLite databases (`opencode.db`, or channel databases such as
 * `opencode-beta.db`), and legacy per-project JSON files under `storage/project` from older versions.
 */
function opencodeProjects(dataDir: string): string[] {
  const folders: string[] = [];
  let entries: string[];

  try {
    entries = readdirSync(dataDir);
  } catch {
    return folders;
  }

  const sqlite = loadSqlite();

  if (sqlite) {
    for (const entry of entries) {
      if (!/^opencode(?:-[^.]+)?\.db$/.test(entry)) continue;
      let db: DatabaseSync | undefined;

      try {
        db = new sqlite.DatabaseSync(path.join(dataDir, entry), {
          readOnly: true,
          timeout: 500,
        });

        const columns = new Set(
          (
            db.prepare('PRAGMA table_info(project)').all() as {name?: unknown}[]
          ).map(c => c.name),
        );

        if (!columns.has('worktree')) continue;

        const sql = columns.has('time_archived')
          ? 'SELECT worktree FROM project WHERE time_archived IS NULL'
          : 'SELECT worktree FROM project';

        for (const row of db.prepare(sql).all() as {worktree?: unknown}[])
          if (typeof row.worktree === 'string') folders.push(row.worktree);
      } catch {
        // Missing table, locked or corrupt database: skip it rather than breaking the scan.
      } finally {
        try {
          db?.close();
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  // Older opencode versions stored one JSON file per project under `storage/project`.
  const legacyDir = path.join(dataDir, 'storage', 'project');
  let legacyFiles: string[];

  try {
    legacyFiles = readdirSync(legacyDir);
  } catch {
    return folders;
  }

  for (const file of legacyFiles) {
    if (!file.endsWith('.json')) continue;
    const worktree = readObject(path.join(legacyDir, file))?.worktree;
    if (typeof worktree === 'string') folders.push(worktree);
  }

  return folders;
}

const APP_NAMES: Record<ImportAppId, string> = {
  'claude-code': 'Claude Code',
  'claude-desktop': 'Claude Desktop',
  codex: 'Codex',
  cursor: 'Cursor',
  vscode: 'VS Code',
  windsurf: 'Windsurf',
  kiro: 'Kiro',
  'gemini-cli': 'Gemini CLI',
  opencode: 'opencode',
};

function readStandardServers(file: string): Json {
  const servers = readObject(file)?.mcpServers;

  return isObject(servers) ? servers : {};
}

function readVscodeFork(
  home: string,
  platform: NodeJS.Platform,
  opts: {
    id: ImportAppId;
    product: string;
    configDir: string;
    mcpFile: string;
    requireConfigDir?: boolean;
  },
): [ImportAppId, AppSetup] | undefined {
  const userData = appUserData(home, platform, opts.product);
  const installed = opts.requireConfigDir
    ? exists(opts.configDir)
    : exists(opts.configDir) || exists(userData);

  if (!installed) return undefined;

  return [
    opts.id,
    {
      servers: readStandardServers(opts.mcpFile),
      dialect: 'standard',
      projects: vscodeWorkspaces(
        path.join(userData, 'User', 'workspaceStorage'),
      ),
      skillDirs: [path.join(opts.configDir, 'skills')],
    },
  ];
}

function readEditorApps(
  home: string,
  platform: NodeJS.Platform,
): [ImportAppId, AppSetup][] {
  const at = (...parts: string[]) => path.join(home, ...parts);
  const apps: [ImportAppId, AppSetup][] = [];

  const cursor = readVscodeFork(home, platform, {
    id: 'cursor',
    product: 'Cursor',
    configDir: at('.cursor'),
    mcpFile: at('.cursor', 'mcp.json'),
    requireConfigDir: true,
  });

  if (cursor) apps.push(cursor);

  const vscodeData = appUserData(home, platform, 'Code');

  if (exists(vscodeData) || exists(at('.vscode'))) {
    apps.push([
      'vscode',
      {
        servers: readVscodeServers(home, vscodeData),
        dialect: 'standard',
        projects: vscodeWorkspaces(
          path.join(vscodeData, 'User', 'workspaceStorage'),
        ),
        skillDirs: [at('.vscode', 'skills')],
      },
    ]);
  }

  const windsurf = readVscodeFork(home, platform, {
    id: 'windsurf',
    product: 'Windsurf',
    configDir: at('.codeium', 'windsurf'),
    mcpFile: at('.codeium', 'windsurf', 'mcp_config.json'),
  });

  if (windsurf) apps.push(windsurf);

  const kiro = readVscodeFork(home, platform, {
    id: 'kiro',
    product: 'Kiro',
    configDir: at('.kiro'),
    mcpFile: at('.kiro', 'settings', 'mcp.json'),
  });

  if (kiro) apps.push(kiro);

  return apps;
}

/** Each agent's setup when it is installed, in the order shown. */
function readApps(
  home: string,
  platform: NodeJS.Platform,
): [ImportAppId, AppSetup][] {
  const apps: [ImportAppId, AppSetup][] = [];
  const at = (...parts: string[]) => path.join(home, ...parts);

  // Claude Code: one file for its user-wide servers and the folders it was run in.
  const claude = readObject(at('.claude.json'));

  if (claude || exists(at('.claude')))
    apps.push([
      'claude-code',
      {
        servers: isObject(claude?.mcpServers) ? claude.mcpServers : {},
        dialect: 'standard',
        projects: isObject(claude?.projects)
          ? Object.keys(claude.projects)
          : [],
        skillDirs: [at('.claude', 'skills')],
      },
    ]);

  // Claude Desktop: official user-wide MCP server config.
  const claudeDesktopConfig = path.join(
    appUserData(home, platform, 'Claude'),
    'claude_desktop_config.json',
  );

  if (exists(claudeDesktopConfig)) {
    apps.push([
      'claude-desktop',
      {
        servers: readStandardServers(claudeDesktopConfig),
        dialect: 'standard',
        projects: [],
        skillDirs: [],
      },
    ]);
  }

  // Codex, CLI and desktop app alike.
  if (exists(at('.codex'))) {
    const config = readObject(at('.codex', 'config.toml'), parseToml);

    apps.push([
      'codex',
      {
        servers: isObject(config?.mcp_servers) ? config.mcp_servers : {},
        dialect: 'codex',
        projects: isObject(config?.projects)
          ? Object.keys(config.projects)
          : [],
        skillDirs: [at('.codex', 'skills')],
      },
    ]);
  }

  apps.push(...readEditorApps(home, platform));

  const geminiSettings = at('.gemini', 'settings.json');
  const geminiSkills = at('.gemini', 'skills');

  if (exists(geminiSettings) || exists(geminiSkills)) {
    apps.push([
      'gemini-cli',
      {
        servers: readStandardServers(geminiSettings),
        dialect: 'standard',
        projects: [],
        skillDirs: [geminiSkills],
      },
    ]);
  }

  const opencode = at('.config', 'opencode');
  const opencodeData = at('.local', 'share', 'opencode');

  if (exists(opencode) || exists(opencodeData)) {
    const config = ['opencode.json', 'opencode.jsonc', 'config.json']
      .map(file => readObject(path.join(opencode, file), parseJsonc))
      .find(Boolean);

    apps.push([
      'opencode',
      {
        servers: isObject(config?.mcp) ? config.mcp : {},
        dialect: 'opencode',
        projects: opencodeProjects(opencodeData),
        skillDirs: [
          path.join(opencode, 'skills'),
          path.join(opencode, 'skill'),
        ],
      },
    ]);
  }

  return apps;
}

/** A folder as the file system spells it, so two spellings of one folder compare equal; undefined when it isn't one. */
function realFolder(folder: string): string | undefined {
  try {
    const real = realpathSync.native(folder);

    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

const inside = (child: string, parent: string) => {
  const rel = path.relative(parent, child);

  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

/** Rejects paths that are never user projects even before git resolution (home, root, node_modules, temp dirs). */
function isIgnoredPath(folder: string, home: string): boolean {
  if (folder === home || folder === path.parse(folder).root) return true;
  if (inside(home, folder)) return true;

  const parts = (
    inside(folder, home) ? path.relative(home, folder) : folder
  ).split(path.sep);

  if (parts.includes('node_modules')) return true;

  const temporary = [tmpdir(), '/tmp', '/private/tmp', '/var/folders'].flatMap(
    t => [t, realFolder(t) ?? t],
  );

  // A home folder that is itself temporary (a test's, a container's) has its projects there too.
  return temporary.some(
    t => !inside(home, t) && (folder === t || inside(folder, t)),
  );
}

/**
 * Whether a resolved folder is a project worth offering. Inside the home folder, dot-folders hold tools' own data;
 * linked worktrees inside dot-folders are resolved to their main repo before this check.
 */
function isProjectFolder(folder: string, home: string): boolean {
  if (isIgnoredPath(folder, home)) return false;

  const parts = (
    inside(folder, home) ? path.relative(home, folder) : folder
  ).split(path.sep);

  return !(inside(folder, home) && parts.some(p => p.startsWith('.')));
}

interface ResolvedProject {
  root: string;
  isRepo: boolean;
  gitDir?: string;
  worktreeGitDir?: string;
}

/**
 * Walks up from `folder` (stopping before `home` or filesystem root) to find an enclosing `.git`.
 * - Subdirectories inside a repo collapse to the repo root.
 * - Linked worktrees (`.git` file whose gitdir has a `commondir`) collapse to their main repo root when non-bare.
 * - Submodules (`.git` file without `commondir`) stay at their own root.
 */
function resolveGitProject(folder: string, home: string): ResolvedProject {
  const fsRoot = path.parse(folder).root;
  let dir = folder;

  while (dir !== home && dir !== fsRoot) {
    const dotGit = path.join(dir, '.git');
    const st = exists(dotGit);

    if (st) {
      if (st.isDirectory()) return {root: dir, isRepo: true, gitDir: dotGit};

      if (st.isFile()) {
        const to = /^gitdir:\s*(.+?)\s*$/m.exec(read(dotGit) ?? '')?.[1];

        if (to) {
          const own = path.resolve(dir, to);
          const commonRef = read(path.join(own, 'commondir'))?.trim();

          if (commonRef) {
            const common = realFolder(path.resolve(own, commonRef));

            if (
              common &&
              path.basename(common) === '.git' &&
              !/^\s*bare\s*=\s*true\b/im.test(
                read(path.join(common, 'config')) ?? '',
              )
            ) {
              const mainRoot = realFolder(path.dirname(common));

              if (mainRoot)
                return {
                  root: mainRoot,
                  isRepo: true,
                  gitDir: common,
                  worktreeGitDir: own,
                };
            }
          }

          return {root: dir, isRepo: true, gitDir: own};
        }
      }
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  return {root: folder, isRepo: false};
}

/** Latest mtime (ms) across the folder and its git metadata files, so active repos & worktrees sort first. */
function activityTime(
  folder: string,
  gitDirs: (string | undefined)[],
): number | undefined {
  let latest = exists(folder)?.mtimeMs ?? 0;

  for (const gitDir of gitDirs) {
    if (!gitDir) continue;

    for (const rel of [
      'index',
      'HEAD',
      'FETCH_HEAD',
      path.join('logs', 'HEAD'),
    ]) {
      const mtime = exists(path.join(gitDir, rel))?.mtimeMs;
      if (mtime && mtime > latest) latest = mtime;
    }
  }

  return latest > 0 ? Math.round(latest) : undefined;
}

/** Timestamps within a minute of each other (e.g. folders created together) fall through to app count and name. */
const ACTIVITY_TIE_MS = 60 * 1000;

type ScannedProject = FoundProject & {isRepo: boolean};

/** Resolves one raw folder from an agent and merges it into `projects` under its canonical root. */
function collectProject(
  projects: Map<string, ScannedProject>,
  folder: string,
  app: ImportAppId,
  realHome: string,
  haveFolders: ReadonlySet<string>,
): void {
  const real = path.isAbsolute(folder) ? realFolder(folder) : undefined;
  if (!real || isIgnoredPath(real, realHome)) return;

  const resolved = resolveGitProject(real, realHome);
  if (!isProjectFolder(resolved.root, realHome)) return;

  const activeAt = activityTime(resolved.root, [
    resolved.gitDir,
    resolved.worktreeGitDir,
  ]);

  const found = projects.get(resolved.root);

  if (!found) {
    projects.set(resolved.root, {
      path: resolved.root,
      from: [app],
      existing: haveFolders.has(resolved.root),
      isRepo: resolved.isRepo,
      ...(activeAt !== undefined && {lastActiveAt: activeAt}),
    });

    return;
  }

  if (!found.from.includes(app)) found.from.push(app);
  if (resolved.isRepo) found.isRepo = true;

  if (
    activeAt !== undefined &&
    (found.lastActiveAt === undefined || activeAt > found.lastActiveAt)
  )
    found.lastActiveAt = activeAt;
}

/** Orders projects newest-first in fixed 1-minute buckets for strict weak ordering; ties fall through to app count, then name. */
function compareProjects(a: FoundProject, b: FoundProject): number {
  const bucketA = Math.floor((a.lastActiveAt ?? 0) / ACTIVITY_TIE_MS);
  const bucketB = Math.floor((b.lastActiveAt ?? 0) / ACTIVITY_TIE_MS);
  if (bucketA !== bucketB) return bucketB - bucketA;

  if (a.from.length !== b.from.length) return b.from.length - a.from.length;

  return byName({name: path.basename(a.path)}, {name: path.basename(b.path)});
}

const byName = (a: {name: string}, b: {name: string}) =>
  a.name.localeCompare(b.name, undefined, {sensitivity: 'base'});

/**
 * What Claude Code, Codex, Cursor and opencode have set up under `home`, with what n8n Werk already has marked
 * `existing`. It only reads. Something several agents have is listed once, with the config of the first that has it.
 */
export function findSetups(
  home: string,
  existing: Existing = {servers: [], folders: []},
  platform: NodeJS.Platform = process.platform,
): FoundSetup {
  const realHome = realFolder(home) ?? home;
  const apps = readApps(home, platform);

  const haveServers = new Set(existing.servers.map(n => n.toLowerCase()));
  const haveFolders = new Set<string>();

  for (const folder of existing.folders) {
    const real = realFolder(folder) ?? folder;
    haveFolders.add(real);

    if (path.isAbsolute(real)) {
      haveFolders.add(resolveGitProject(real, realHome).root);
    }
  }

  const servers = new Map<string, FoundServer>();
  const projects = new Map<string, ScannedProject>();
  const skills = new Map<string, FoundSkill>();
  const globalSkills = path.join(home, '.agents', 'skills');

  for (const [app, setup] of apps) {
    for (const [rawName, entry] of Object.entries(setup.servers)) {
      const name = serverName(rawName);
      const config = toConfig(entry, setup.dialect, home);
      if (!name || !config) continue;
      const key = name.toLowerCase();
      const found = servers.get(key);

      if (found) found.from.push(app);
      else
        servers.set(key, {
          name,
          config,
          from: [app],
          existing: haveServers.has(key),
        });
    }

    for (const folder of setup.projects)
      collectProject(projects, folder, app, realHome, haveFolders);

    for (const dir of setup.skillDirs) {
      let entries: string[];

      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }

      for (const entry of entries) {
        if (entry.startsWith('.')) continue;
        const skill = read(path.join(dir, entry, 'SKILL.md'));
        if (skill === undefined || 'error' in parseSkill(skill, entry))
          continue;
        const found = skills.get(entry);

        if (!found)
          skills.set(entry, {
            name: entry,
            dir: path.join(dir, entry),
            from: [app],
            existing: Boolean(exists(path.join(globalSkills, entry))),
          });
        else if (!found.from.includes(app)) found.from.push(app);
      }
    }
  }

  // A non-repo folder holding other projects (a `~/Projects` someone opened once) is a container, not a project.
  const folders = [...projects.keys()];
  const leaves = [...projects.values()].filter(
    p => p.isRepo || !folders.some(other => inside(other, p.path)),
  );

  return {
    apps: apps.map(([id]) => ({id, name: APP_NAMES[id]})),
    servers: [...servers.values()].sort(byName),
    // Most recently active repos first, then ones most agents know, then name.
    projects: leaves
      .sort(compareProjects)
      .map(({isRepo: _, ...project}) => project),
    skills: [...skills.values()].sort(byName),
  };
}
