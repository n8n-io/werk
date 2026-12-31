/**
 * Drops the unsaved edits of threads and new thread pages that are gone for good, which nothing can show anymore. A
 * thread deleted from this window drops its own as it goes; this is for every other way. Edits that may still be
 * reached are kept, so anything short of certain keeps them.
 */
import type {PortableApi} from '@n8n-werk/protocol/host-api/ipc';
import type {AppState} from '@n8n-werk/protocol/host-api/types';

import {parseNewThreadKey} from '../../lib/places';
import {draftScopes, dropDrafts} from './file-drafts';

type DraftsHost = Pick<
  PortableApi,
  'getAppState' | 'onAppStateChanged' | 'getAgentTranscript'
>;

/**
 * Whether the host says it has no such thread. The list a window is sent leaves threads out (the oldest of many, those
 * of a signed-out cloud account), so a thread missing from it is asked for by name: the host looks among all it has.
 * No answer, or another failure, isn't a no.
 */
async function isDeleted(host: DraftsHost, threadId: string): Promise<boolean> {
  try {
    // A read that changes nothing, of a subagent no thread has.
    await host.getAgentTranscript(threadId, 'unsaved-edits');

    return false;
  } catch (error) {
    return error instanceof Error && error.message.includes('Thread not found');
  }
}

async function check(host: DraftsHost, state: AppState): Promise<void> {
  // A host with no project at all may be one that was reset or lost its data: it can't say what was deleted.
  if (state.workspaces.length === 0) return;
  const projects = new Set(state.workspaces.map(w => w.id));
  const listed = new Set(state.threads.map(t => t.id));
  const unlisted: string[] = [];

  for (const scope of draftScopes()) {
    if (scope.startsWith('new:')) {
      // A new thread's page has no thread to ask about: it's gone with its project, and projects are all listed.
      const page = parseNewThreadKey(scope);
      if (page && !projects.has(page.workspaceId)) dropDrafts(scope);
    } else if (scope && !listed.has(scope)) unlisted.push(scope);
  }

  for (const threadId of unlisted)
    if (await isDeleted(host, threadId)) dropDrafts(threadId);
}

/** Checks the kept edits now and each time the host's workspace changes, as it does when anything is deleted. */
export function dropOrphanDrafts(host: DraftsHost): () => void {
  let next: AppState | undefined;
  let checking = false;

  async function take(state: AppState): Promise<void> {
    next = state;
    // One check at a time; states that arrive meanwhile are covered by one more, of the latest.
    if (checking) return;
    checking = true;

    while (next) {
      const latest = next;
      next = undefined;
      await check(host, latest).catch((error: unknown) =>
        console.error("Couldn't check unsaved edits:", error),
      );
    }

    checking = false;
  }

  const off = host.onAppStateChanged(state => void take(state));

  host
    .getAppState()
    .then(take, (error: unknown) =>
      console.error("Couldn't check unsaved edits:", error),
    );

  return off;
}
