import {renderMemory} from '@n8n-werk/core';
import {
  type MemoryProposal,
  type MemoryScope,
  type MemoryStore,
  memoryScopeKey,
} from '@n8n-werk/protocol';

import type {WorkspaceStore} from '../stores/workspace-store';

export interface ProjectMemoryScopes {
  /**
   * Where facts about the project go: the project's own, keyed on its id, so a renamed or moved repository (a changed
   * remote) doesn't leave its memory behind.
   */
  project: MemoryScope;
  /** Other memories its threads read too; for a thread in a named project, that project's. */
  alsoRead: MemoryScope[];
}

export interface ThreadMemoryScopes extends ProjectMemoryScopes {
  /** The named project the thread belongs to right now; absent in "No project". Also in `alsoRead`. */
  group?: MemoryScope;
}

/** Whether the project's threads use long-term memory; on unless the user turned it off. */
export function memoryOn(store: WorkspaceStore, projectId: string): boolean {
  return !store.projects.find(p => p.id === projectId)?.memoryOff;
}

export function projectMemoryScopes(
  _store: WorkspaceStore,
  projectId: string,
): ProjectMemoryScopes {
  return {project: {kind: 'project', projectId}, alsoRead: []};
}

/**
 * The memories of a workspace's named projects: none for "No project" (the group `default`), with the Projects
 * feature off, or with the workspace's memory off.
 */
export function groupMemoryScopes(
  store: WorkspaceStore,
  projectId: string,
  projectsOn: boolean,
): Extract<MemoryScope, {kind: 'group'}>[] {
  if (!projectsOn) return [];
  const project = store.project(projectId);
  if (!project || project.memoryOff) return [];

  return (project.groups ?? [])
    .filter(g => g.id !== 'default')
    .map(g => ({kind: 'group', projectId, groupId: g.id}));
}

/**
 * What one thread reads and writes, as things are now: call it again for every turn or tool call rather than keeping
 * the result, since the thread or its worktree can move to another named project. `projectsOn` is the Projects
 * feature flag; without it, or with the workspace's memory off, there is no named project's memory.
 */
export function threadMemoryScopes(
  store: WorkspaceStore,
  projectId: string,
  threadId: string,
  projectsOn: boolean,
): ThreadMemoryScopes {
  const scopes = projectMemoryScopes(store, projectId);
  const project = store.project(projectId);
  const thread = store.thread(threadId);
  if (
    !projectsOn ||
    !project ||
    project.memoryOff ||
    thread?.projectId !== projectId
  )
    return scopes;

  const worktreeId = thread.worktreeId;
  const groupId =
    thread.orchestratorGroupId ??
    (worktreeId
      ? project.groups?.find(
          g => g.id !== 'default' && g.worktreeIds.includes(worktreeId),
        )?.id
      : thread.workspaceGroupId);

  // "No project" has no memory of its own, and neither does a named project that was deleted.
  if (
    !groupId ||
    groupId === 'default' ||
    !project.groups?.some(g => g.id === groupId)
  )
    return scopes;

  const group: MemoryScope = {kind: 'group', projectId, groupId};

  return {...scopes, group, alsoRead: [...scopes.alsoRead, group]};
}

/**
 * Why a pending change to a named project's memory can't be approved any more, or undefined when it can: the named
 * project is gone or its memory is off, or the thread that proposed it has left it since.
 */
export function staleGroupProposal(
  store: WorkspaceStore,
  proposal: Pick<MemoryProposal, 'scope' | 'source'>,
  projectsOn: boolean,
): string | undefined {
  const {scope, source} = proposal;
  if (scope.kind !== 'group') return undefined;
  const project = store.project(scope.projectId);
  if (
    !projectsOn ||
    !project ||
    project.memoryOff ||
    !project.groups?.some(g => g.id === scope.groupId)
  )
    return 'the project it was for is gone, or its memory is off.';
  if (!source.startsWith('thread:')) return undefined;
  const now = threadMemoryScopes(
    store,
    scope.projectId,
    source.slice('thread:'.length),
    projectsOn,
  ).group;

  return now && memoryScopeKey(now) === memoryScopeKey(scope)
    ? undefined
    : 'the thread that proposed it is no longer in that project.';
}

/** What the Observer is shown, so it doesn't suggest keeping facts memory already has. */
export async function longTermForObserver(
  memory: MemoryStore,
  scopes: ProjectMemoryScopes,
): Promise<string> {
  const all: MemoryScope[] = [
    {kind: 'user'},
    scopes.project,
    ...scopes.alsoRead,
  ];

  return renderMemory(
    await Promise.all(
      all.map(async scope => ({
        title: memoryScopeKey(scope),
        entries: await memory.find({scopes: [scope], limit: 200}),
        flat: scope.kind === 'group',
      })),
    ),
  );
}
