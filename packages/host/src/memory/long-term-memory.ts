import {renderMemory} from '@n8n-werk/core';
import {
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
  /** Other memories its threads read too; none today. */
  alsoRead: MemoryScope[];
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
      })),
    ),
  );
}
