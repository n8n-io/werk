import {renderMemory} from '@n8n-loop/core';
import {
  type MemoryScope,
  type MemoryStore,
  memoryScopeKey,
} from '@n8n-loop/protocol';

import type {WorkspaceStore} from '../stores/workspace-store';

export interface ProjectMemoryScopes {
  /** Where facts about the project go: its first repository's, keyed on the remote, else the project's own. */
  project: MemoryScope;
  /** The project's other repositories, which its threads read too. */
  alsoRead: MemoryScope[];
}

/** Whether the project's threads use long-term memory; on unless the user turned it off. */
export function memoryOn(store: WorkspaceStore, projectId: string): boolean {
  return !store.projects.find(p => p.id === projectId)?.memoryOff;
}

export function projectMemoryScopes(
  store: WorkspaceStore,
  projectId: string,
): ProjectMemoryScopes {
  const project = store.projects.find(p => p.id === projectId);
  const repos = [
    ...new Set(
      (project?.sources ?? []).flatMap(s =>
        s.repo?.remote ? [s.repo.remote] : [],
      ),
    ),
  ].map((remote): MemoryScope => ({kind: 'repo', remote}));

  const [first, ...rest] = repos;

  return first
    ? {project: first, alsoRead: rest}
    : {project: {kind: 'project', projectId}, alsoRead: []};
}

/** What the Observer is shown, so it doesn't suggest keeping facts memory already has. */
export async function longTermForObserver(
  memory: MemoryStore,
  scopes: ProjectMemoryScopes,
  visibilities: readonly string[],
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
        entries: await memory.find({
          scopes: [scope],
          visibilities: [...visibilities],
          limit: 200,
        }),
      })),
    ),
  );
}
