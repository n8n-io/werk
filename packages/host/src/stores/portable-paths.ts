import {isAbsolute, posix, relative, sep, win32} from 'node:path';

/**
 * Paths inside the host's data folder (the worktrees and bot folders n8n Werk keeps) are saved relative to it, as
 * `$data/…`, so workspace.json doesn't name one machine's folders: another host, or the same data folder moved,
 * resolves them against its own. Paths elsewhere (the user's project folders) are this host's bindings and stay as
 * they are.
 */
const DATA = '$data';

/** Legacy sibling userData folder names whose managed subdirs migrate under the current `dataDir`. */
const LEGACY_DATA_DIR_NAMES = ['n8n Loop', 'Rokura'] as const;

/** Subfolders inside `dataDir` that belong to the app itself and should follow `dataDir` across renames. */
const MANAGED_DATA_SUBDIRS = ['worktrees', 'bots'] as const;

export function toPortable(path: string, dataDir: string): string {
  const rel = relative(dataDir, path);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return path;

  return `${DATA}/${rel.split(sep).join('/')}`;
}

export function fromPortable(path: string, dataDir: string): string {
  if (!path.startsWith(`${DATA}/`)) return path;

  const isWin = dataDir.includes('\\') || /^[a-zA-Z]:/.test(dataDir);
  const pathApi = isWin ? win32 : posix;

  return pathApi.join(dataDir, ...path.slice(DATA.length + 1).split('/'));
}

/**
 * Rewrites legacy absolute paths under a sibling `n8n Loop/(worktrees|bots)/…` or `Rokura/(worktrees|bots)/…`
 * folder to the corresponding path under `dataDir`. Leaves paths outside those managed subfolders (and paths when
 * `dataDir` itself is still the legacy folder) untouched.
 */
export function normalizeLegacyDataPath(path: string, dataDir: string): string {
  if (!path || !dataDir) return path;

  const isWin = dataDir.includes('\\') || /^[a-zA-Z]:/.test(dataDir);
  const pathApi = isWin ? win32 : posix;
  const normalizedDataDir = pathApi.normalize(dataDir);
  const parent = pathApi.dirname(normalizedDataDir);

  for (const legacyName of LEGACY_DATA_DIR_NAMES) {
    const legacyDir = pathApi.normalize(pathApi.join(parent, legacyName));
    const sameDir = isWin
      ? legacyDir.toLowerCase() === normalizedDataDir.toLowerCase()
      : legacyDir === normalizedDataDir;

    if (sameDir) continue;

    for (const subdir of MANAGED_DATA_SUBDIRS) {
      const legacySub = pathApi.join(legacyDir, subdir);
      const rel = pathApi.relative(legacySub, path);

      if (!rel || rel.startsWith('..') || pathApi.isAbsolute(rel)) continue;

      return pathApi.join(normalizedDataDir, subdir, rel);
    }
  }

  return path;
}

/** Expands `$data/…` tokens and rewrites legacy `n8n Loop` / `Rokura` managed paths to `dataDir`. */
export function resolveStoredDataPath(path: string, dataDir: string): string {
  if (!path || !dataDir) return path;

  return normalizeLegacyDataPath(fromPortable(path, dataDir), dataDir);
}

interface WithWorktrees {
  projects?: {
    sources?: {kind: string; path?: string}[];
    worktrees?: {repos: {path: string}[]}[];
  }[];
}

/** The workspace with each managed folder path (worktrees and folder sources) mapped by `fn`. */
export function mapWorktreePaths<T extends WithWorktrees>(
  data: T,
  fn: (path: string) => string,
): T {
  if (!data.projects) return data;

  return {
    ...data,
    projects: data.projects.map(p => {
      const sources = p.sources?.map(s =>
        s.kind === 'folder' && typeof s.path === 'string'
          ? {...s, path: fn(s.path)}
          : s,
      );

      const worktrees = p.worktrees?.map(w => ({
        ...w,
        repos: w.repos.map(r => ({...r, path: fn(r.path)})),
      }));

      if (!sources && !worktrees) return p;

      return {
        ...p,
        ...(sources && {sources}),
        ...(worktrees && {worktrees}),
      };
    }),
  };
}
