import type {RepoIdentity} from '@n8n-werk/protocol/host-api/types';

import type {WorkspaceStore} from '../stores/workspace-store';
import {defaultBranch, git, repoRoot} from './git';

/**
 * One name for a repository however it was cloned: `git@github.com:acme/api.git`, `https://user:token@github.com/acme/api`
 * and `ssh://git@github.com/acme/api.git` all become `github.com/acme/api`. Credentials never end up in it. Local paths
 * and `file://` remotes are kept as they are, since they only mean something on this machine.
 */
export function canonicalRemote(url: string): string {
  const trimmed = url.trim();
  let host: string;
  let path: string;
  const scp = /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.exec(trimmed);

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    let parsed: URL;

    try {
      parsed = new URL(trimmed);
    } catch {
      return trimmed;
    }

    if (parsed.protocol === 'file:') return trimmed;
    host = parsed.hostname;
    path = parsed.pathname;
  } else if (scp) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    return trimmed;
  }

  path = path.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');

  return `${host.toLowerCase()}/${path}`;
}

/**
 * Canonical network remote suitable for sharing in a portable bundle (no credentials, no `.git`), or null for empty,
 * `file://`, or local filesystem remotes that would only be meaningful on this machine.
 */
export function exportableRemote(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;

  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    try {
      if (new URL(trimmed).protocol === 'file:') return null;
    } catch {
      return null;
    }

    return canonicalRemote(trimmed);
  }

  // Exclude Windows drive paths like C:\repo before matching SCP-style host:path remotes.
  if (
    !/^[a-z]:[/\\]/i.test(trimmed) &&
    /^(?:[^@/]+@)?([^:/]+):(?!\/)(.+)$/.test(trimmed)
  ) {
    return canonicalRemote(trimmed);
  }

  // Already canonical `host/path` (e.g. `github.com/acme/api`), never a local path.
  if (
    !trimmed.startsWith('/') &&
    !trimmed.startsWith('.') &&
    !trimmed.startsWith('~')
  ) {
    const slash = trimmed.indexOf('/');

    if (slash > 0) {
      const host = trimmed.slice(0, slash);
      const rest = trimmed
        .slice(slash + 1)
        .replace(/^\/+|\/+$/g, '')
        .replace(/\.git$/i, '');

      if (host.includes('.') && rest) return `${host.toLowerCase()}/${rest}`;
    }
  }

  return null;
}

/** Which repository `dir` is a checkout of, or undefined when it isn't in one. */
export async function repoIdentity(
  dir: string,
): Promise<RepoIdentity | undefined> {
  if (!(await repoRoot(dir))) return undefined;
  const url = await git(dir, ['remote', 'get-url', 'origin']).catch(() => '');

  return {
    remote: url.trim() ? canonicalRemote(url) : null,
    defaultBranch: await defaultBranch(dir),
  };
}

/** Looks at every folder of the projects (all, or one) and records which repository it is. Never throws. */
export async function refreshRepoIdentities(
  store: WorkspaceStore,
  projectId?: string,
): Promise<void> {
  const projects = projectId
    ? store.projects.filter(p => p.id === projectId)
    : store.projects;

  for (const project of projects) {
    const found = new Map<string, RepoIdentity | undefined>();

    for (const source of project.sources) {
      // A folder with no place on this host keeps what the host that has it found.
      if (source.kind === 'folder' && !source.path) continue;
      found.set(
        source.id,
        source.kind === 'folder'
          ? await repoIdentity(source.path).catch(() => undefined)
          : source.repo,
      );
    }

    store.setRepoIdentities(project.id, found);
  }
}
