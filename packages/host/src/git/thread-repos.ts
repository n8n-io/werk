import {basename} from 'node:path';

import type {WorkspaceStore} from '../stores/workspace-store';
import type {LiveRepo} from '../threads/turn-history';
import {gitRoots} from './branch-sync';
import {type GitHost, localGit} from './git-host';
import {canonicalRemote} from './repo-identity';

/** How a repository is known on any machine: its canonical remote, else its folder's name. */
export async function repoKey(
  dir: string,
  host: GitHost = localGit,
): Promise<{key: string; remote: string | null}> {
  const url = await host
    .git(dir, ['remote', 'get-url', 'origin'])
    .catch(() => '');

  const remote = url ? canonicalRemote(url) : null;
  const top = await host
    .git(dir, ['rev-parse', '--show-toplevel'])
    .catch(() => dir);

  return {key: remote ?? basename(top), remote};
}

/**
 * The repositories a thread on this laptop works in: its worktree's, or, for Local, the project's own (which the
 * user and other Local threads share, so their snapshots hold whatever was in the checkout at the end of the turn).
 */
export async function localThreadRepos(
  store: WorkspaceStore,
  threadId: string,
): Promise<LiveRepo[]> {
  const meta = store.thread(threadId);
  if (!meta) return [];
  const project = store.workspace(meta.workspaceId);
  if (!project) return [];

  const dirs = meta.worktreeId
    ? (project.worktrees
        ?.find(w => w.id === meta.worktreeId)
        ?.repos.map(r => r.path) ?? [])
    : await gitRoots(project);

  return Promise.all(
    dirs.map(async dir => ({...(await repoKey(dir)), dir, host: localGit})),
  );
}
