import {type KeyPress, matchesShortcut} from '../../../../shared/shortcuts';

/** Whether a key press is Cmd+P (Ctrl+P elsewhere), the quick-open shortcut. */
export function isQuickOpenShortcut(e: KeyPress, mac: boolean): boolean {
  return matchesShortcut('quick-open', e, {mac});
}

/** A path as a file name and the folder it's in. */
export function splitPath(path: string): {name: string; dir: string} {
  const cut = path.lastIndexOf('/');

  return cut < 0
    ? {name: path, dir: ''}
    : {name: path.slice(cut + 1), dir: path.slice(0, cut)};
}

const MAX_ROWS = 100;

/** One checkout of the current project: its main branch (worktreeId null) or a local worktree. */
export interface QuickOpenPlace {
  /** Worktree id, or null for the project's main local checkout. */
  worktreeId: string | null;
  /** The display name: the main branch name (or "Local") or the worktree's name. */
  name: string;
  /** The worktree's branch when it differs from `name`, for filtering and secondary display. */
  branch?: string;
}

/**
 * The local checkouts (main branch + local worktrees without problems) for the current project's quick-open switcher.
 * Returns an empty list when the project has no local worktrees (nothing to switch between).
 */
export function quickOpenPlaces(
  worktrees: readonly {
    id: string;
    name: string;
    createdAt: number;
    placement?: string;
    problem: string | null;
    repos: readonly {branch: string}[];
  }[],
  localBranch: string | null | undefined,
): QuickOpenPlace[] {
  const local = worktrees
    .filter(w => (w.placement ?? 'local') === 'local' && !w.problem)
    .sort((a, b) => a.createdAt - b.createdAt);

  if (local.length === 0) return [];

  return [
    {worktreeId: null, name: localBranch || 'Local'},
    ...local.map(w => {
      const branch = [...new Set(w.repos.map(r => r.branch))].join(', ');

      return {
        worktreeId: w.id,
        name: w.name,
        ...(branch && branch !== w.name ? {branch} : {}),
      };
    }),
  ];
}

/** Filters quick-open places by name or branch (case-insensitive substring). */
export function filterQuickOpenPlaces(
  places: readonly QuickOpenPlace[],
  term: string,
): QuickOpenPlace[] {
  const q = term.toLowerCase();
  if (!q) return [...places];

  return places.filter(
    p =>
      p.name.toLowerCase().includes(q) ||
      (p.branch?.toLowerCase().includes(q) ?? false),
  );
}

/** The rows to show: the recently opened files when nothing is typed (newest first), else the search's matches. */
export function quickOpenRows(
  term: string,
  recent: readonly string[],
  matches: readonly string[],
): {path: string; recent: boolean}[] {
  const paths = term ? matches : [...recent].reverse();

  return [...new Set(paths)]
    .slice(0, MAX_ROWS)
    .map(path => ({path, recent: !term}));
}
