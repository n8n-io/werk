import {HostError} from '@n8n-werk/protocol/host-api/errors';
import type {Viewing} from '@n8n-werk/protocol/host-api/open-thread';

import type {Host} from '../create-host';
import type {Dispatcher} from '../dispatcher';
import {fileReadHandlers, type OpenPlace} from '../handlers/file-handlers';
import type {WorkspaceStore} from '../stores/workspace-store';
import {noAppHandlers} from './no-app';

const openThreadChanged = () =>
  new HostError(
    'Another device opened a different thread meanwhile. Start the new thread again.',
    {code: 'open_thread_changed'},
  );

type OpenThread = Pick<
  WorkspaceStore,
  'activeThreadId' | 'activeProjectId' | 'draftRevision'
>;

/** Whether the new thread a client shows is the one the host has open. */
const sameDraft = (store: OpenThread, viewing: Viewing): boolean =>
  !store.activeThreadId &&
  store.activeProjectId === viewing.projectId &&
  store.draftRevision === viewing.draftRevision;

/**
 * Where the files of what a client shows are. A thread says so itself, so the project the client names isn't used. Only
 * the open new thread is known; another one is refused, as in `showOnHost`.
 */
function viewedPlace(
  store: OpenThread & Pick<WorkspaceStore, 'thread'>,
  viewing: Viewing,
): OpenPlace {
  if (viewing.threadId) {
    const thread = store.thread(viewing.threadId);
    if (!thread) throw new Error('That thread is gone.');

    return {projectId: thread.projectId, threadId: thread.id};
  }

  if (!sameDraft(store, viewing)) throw openThreadChanged();

  return {projectId: viewing.projectId, threadId: null};
}

/** Serves reads of files for what a client shows, leaving the host's open thread as it is. */
export const readsForViewing =
  ({context, dispatcher}: Pick<Host, 'context' | 'dispatcher'>) =>
  (viewing: Viewing): Dispatcher => {
    const place = viewedPlace(context.store, viewing);
    const reads = {...noAppHandlers, ...fileReadHandlers(context, () => place)};

    return dispatcher(() => reads);
  };

/**
 * Makes what a client shows the host's open thread again, when another client has since opened something else. A thread
 * is simply reopened. A new one can't be: where it would start is no longer known, so the call is refused rather than
 * sent to whichever thread is open now, or started where another device's new thread would.
 */
export function showOnHost(
  store: OpenThread,
  dispatcher: Dispatcher,
): (viewing: Viewing) => void {
  return viewing => {
    const {threadId} = viewing;

    if (threadId) {
      if (store.activeThreadId !== threadId)
        dispatcher.callSync('openThread', [threadId], {remote: true});

      return;
    }

    if (!sameDraft(store, viewing)) throw openThreadChanged();
  };
}
