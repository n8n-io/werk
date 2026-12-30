import {basename, dirname} from 'node:path';

import type {AppContext} from '../app-context';
import type {StoredWorkspace} from '../stores/workspace-store';
import {type Git, localRepos} from './git';
import {GitLocks} from './git-locks';

/** The git repositories among the project's folders, each once. */
export async function gitRoots(
  p: StoredWorkspace,
  g: Git = localRepos,
): Promise<string[]> {
  const found = await Promise.all(
    p.sources.map(async a =>
      a.kind === 'folder' && (await g.exists(a.path))
        ? g.repoRoot(a.path)
        : null,
    ),
  );

  // A Set keeps the folders' order, each repository once.
  return [...new Set(found.filter((r): r is string => Boolean(r)))];
}

/**
 * Where a worktree's repository is now, when the folder saved for it is gone (the repository was moved or cloned
 * again elsewhere): the one the worktree's own checkout points at, else the project's repository of the same name.
 * Null when the saved folder is still there, or nothing better is found.
 */
async function movedRepoRoot(
  r: {repoRoot: string; path: string},
  roots: () => Promise<string[]>,
  g: Git,
): Promise<string | null> {
  if (!r.repoRoot || (await g.exists(r.repoRoot))) return null;

  if (await g.exists(r.path)) {
    const common = await g
      .git(r.path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
      .then(
        out => out.trim(),
        () => '',
      );

    if (basename(common) === '.git') return g.repoRoot(dirname(common));
  }

  return (
    (await roots()).find(root => basename(root) === basename(r.repoRoot)) ??
    null
  );
}

/**
 * Notes the branches the project's worktrees have checked out, which can change outside the app (a terminal, or an
 * agent's `git checkout -b`). Only the labels change: threads belong to their place, not to a branch, so none move.
 * A worktree whose repository was moved is pointed at where it is now, so git can still be run for it.
 */
export async function refreshWorktreeBranches(
  ctx: AppContext,
  workspaceId: string,
  g: Git = localRepos,
  placement: 'local' | 'cloud' = 'local',
): Promise<boolean> {
  const {store} = ctx;
  const project = store.workspace(workspaceId);
  const worktrees = (project?.worktrees ?? []).filter(
    w => (w.placement ?? 'local') === placement,
  );

  if (!project || !worktrees.length) return false;

  const repoRoots = [
    ...new Set(
      worktrees.flatMap(w => w.repos.map(r => r.repoRoot)).filter(Boolean),
    ),
  ];

  const metaKeys = repoRoots.map(r =>
    placement === 'local'
      ? GitLocks.meta(r)
      : GitLocks.cloudMeta(workspaceId, r),
  );

  // A project with a worktree operation under way has checkouts mid-change, so nothing reads them as settled.
  const moving = () =>
    ctx.gitLocks.busy(GitLocks.project(workspaceId, placement)) ||
    ctx.gitLocks.anyBusyKeys(metaKeys);

  if (moving()) return false;
  let found: Promise<string[]> | undefined;
  const roots = () => (found ??= gitRoots(project, g));

  // All at once: reading a branch is quick, but one worktree after another adds up across dozens.
  const actual = new Map(
    await Promise.all(
      worktrees.map(
        async w =>
          [
            w.id,
            await Promise.all(
              w.repos.map(async r => ({
                branch: (await g.exists(r.path))
                  ? await g.currentBranch(r.path)
                  : null,
                repoRoot: await movedRepoRoot(r, roots, g),
              })),
            ),
          ] as const,
      ),
    ),
  );

  // Another operation may have started while git was being read; what was read could be half way through it.
  if (moving()) return false;

  let changed = false;

  for (const w of worktrees) {
    const now = actual.get(w.id) ?? [];
    const repos = w.repos.map((r, i) => {
      const branch = now[i]?.branch;
      const repoRoot = now[i]?.repoRoot;
      const moved = repoRoot ? {...r, repoRoot} : r;
      if (!branch || branch === r.branch) return moved;

      return {
        ...moved,
        branch,
        baseBranch: r.baseBranch === branch ? null : r.baseBranch,
      };
    });

    if (repos.some((r, i) => r !== w.repos[i])) {
      store.updateWorktreeRepos(workspaceId, w.id, repos);
      changed = true;
    }
  }

  if (changed) ctx.broadcastWorkspace();

  return changed;
}
