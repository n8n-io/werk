import {type MemoryScope, type MemoryStore} from '@n8n-werk/protocol';

import type {SkillStores} from '../stores/skill-store';
import type {WorkspaceStore} from '../stores/workspace-store';

type Rescoping = Pick<MemoryStore, 'scopes' | 'proposals' | 'find'> & {
  rescope(from: MemoryScope, to: MemoryScope, reason: string): Promise<number>;
};

/**
 * Project memory used to be kept by repository (its remote) and is now kept by project id. Moves what's still kept
 * by a repository, entries, pending proposals and learned skills, to the project it belongs to: the project with a
 * checkout of that remote, else the project most of its entries' threads ran in (a remote that has since changed).
 * What can't be placed stays where it is. Safe to run on every launch: once moved, there's nothing left to move.
 */
export async function moveRepoMemoryToProjects(opts: {
  memory: Rescoping;
  store: WorkspaceStore;
  skills: SkillStores;
}): Promise<{moved: number; remotes: number}> {
  const {memory, store, skills} = opts;
  const remotes = new Set<string>();

  for (const {scope} of await memory.scopes())
    if (scope.kind === 'repo') remotes.add(scope.remote);
  for (const p of await memory.proposals())
    if (p.status === 'pending' && p.scope.kind === 'repo')
      remotes.add(p.scope.remote);
  for (const p of store.workspaces)
    for (const s of p.sources) if (s.repo?.remote) remotes.add(s.repo.remote);

  let moved = 0;
  let placed = 0;
  const current = new Set(
    store.workspaces.flatMap(p => p.sources.flatMap(s => s.repo?.remote ?? [])),
  );

  // A project's current repository goes first, so its learned skills win over an older one's of the same name.
  for (const remote of [...remotes].sort(
    (a, b) => Number(current.has(b)) - Number(current.has(a)),
  )) {
    const from: MemoryScope = {kind: 'repo', remote};
    const workspaceId =
      store.workspaces.find(p => p.sources.some(s => s.repo?.remote === remote))
        ?.id ?? (await projectOfThreads(memory, store, from));

    if (!workspaceId) continue;
    const to: MemoryScope = {kind: 'workspace', workspaceId};
    const name = store.workspace(workspaceId)?.name ?? workspaceId;

    const n = await memory.rescope(
      from,
      to,
      `Project memory is kept by project now: moved from ${remote} to ${name}.`,
    );

    const skillsMoved = skills.move(from, to);
    if (n || skillsMoved) placed++;
    moved += n;
  }

  return {moved, remotes: placed};
}

/** The project most of the scope's entries were written from, by their `thread:<id>` source. */
async function projectOfThreads(
  memory: Rescoping,
  store: WorkspaceStore,
  scope: MemoryScope,
): Promise<string | undefined> {
  const votes = new Map<string, number>();

  for (const e of await memory.find({scopes: [scope], all: true, limit: 500})) {
    const threadId = /^thread:(.+)$/.exec(e.source)?.[1];
    const workspaceId = threadId && store.thread(threadId)?.workspaceId;
    if (workspaceId && store.workspace(workspaceId))
      votes.set(workspaceId, (votes.get(workspaceId) ?? 0) + 1);
  }

  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0];
}
