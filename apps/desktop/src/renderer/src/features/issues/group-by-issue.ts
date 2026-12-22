/** An item of a machine's worktree list: a worktree on its own, or the worktrees that share one issue. */
export type IssueGroupItem<T> =
  | {kind: 'worktree'; key: string; worktree: T}
  | {kind: 'issue'; key: string; issueId: string; worktrees: T[]};

/**
 * A machine's worktrees with those that show the same Linear issue drawn together: two or more worktrees on one issue
 * become one item, standing where the first of them was, with the worktrees in the order they were given. A worktree
 * alone on its issue, or without one, stays an item of its own, so linking a single worktree changes nothing about the
 * list. Keys are the worktree's id, or `issue:<id>` for a group, so they never collide.
 */
export function groupWorktreesByIssue<T extends {id: string}>(
  worktrees: readonly T[],
  issueIdOf: (worktree: T) => string | null,
): IssueGroupItem<T>[] {
  const byIssue = new Map<string, T[]>();

  for (const w of worktrees) {
    const id = issueIdOf(w);
    if (!id) continue;
    const list = byIssue.get(id);
    if (list) list.push(w);
    else byIssue.set(id, [w]);
  }

  const items: IssueGroupItem<T>[] = [];
  const placed = new Set<string>();

  for (const w of worktrees) {
    const id = issueIdOf(w);
    const shared = id ? byIssue.get(id) : undefined;

    if (!id || !shared || shared.length < 2) {
      items.push({kind: 'worktree', key: w.id, worktree: w});
      continue;
    }

    if (placed.has(id)) continue;
    placed.add(id);
    items.push({
      kind: 'issue',
      key: `issue:${id}`,
      issueId: id,
      worktrees: shared,
    });
  }

  return items;
}

const SEPARATORS = new Set(['/', '-', '_', '.']);

/**
 * Sibling branch names without the start they all share, so worktrees under one issue read by what sets them apart:
 * `flo/cet-1296-tool-node-step` and `flo/cet-1296-tool-node-fix` read `step` and `fix`. The shared start is cut
 * back to its last separator (`/`, `-`, `_` or `.`) so no word is split, and further back while that would leave a
 * name empty (`flo/cet-1-a` and `flo/cet-1-a-b` lose `flo/cet-1-`). Fewer than two names, or no shared start
 * ending at a separator, keeps them whole.
 */
export function stripCommonPrefix(names: readonly string[]): string[] {
  const [first, ...rest] = names;
  if (first === undefined || rest.length === 0) return [...names];

  let common = first.length;

  for (const name of rest) {
    let i = 0;
    while (i < common && i < name.length && name[i] === first[i]) i++;
    common = i;
  }

  // The cut goes just after a separator inside the shared start, the last one that leaves every name something.
  for (let cut = common; cut > 0; cut--) {
    if (!SEPARATORS.has(first[cut - 1] ?? '')) continue;
    if (names.every(n => n.length > cut)) return names.map(n => n.slice(cut));
  }

  return [...names];
}
