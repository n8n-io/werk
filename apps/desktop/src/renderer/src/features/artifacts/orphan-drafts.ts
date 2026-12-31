/**
 * Looks after the unsaved edits of threads that are gone. A thread deleted from this window drops its own as it goes;
 * this is for every other way. One removed because its only message was taken back hands them to the new thread's page
 * the message goes back to. Otherwise, edits of a thread or new thread page that is gone for good are dropped, as
 * nothing can show them anymore. Edits that may still be reached are kept, so anything short of certain keeps them.
 */
import type {PortableApi} from '@n8n-werk/protocol/host-api/ipc';
import type {AppState, ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {newThreadKey, parseNewThreadKey} from '../../lib/places';
import {adoptDrafts, draftScopes, dropDrafts} from './file-drafts';

type DraftsHost = Pick<
  PortableApi,
  'getAppState' | 'onAppStateChanged' | 'onEvent' | 'existingThreads'
>;

/** How long after a turn is taken back its thread may take to go: the host removes it at once. */
const GOES_WITHIN = 30_000;

/** A turn just taken back: if it was its thread's only one, the thread is about to go. */
interface TakenBack {
  at: number;
  /** The thread as it was then, and whether the window had it open. */
  thread?: ThreadSummary;
  open: boolean;
}

const takenBackListeners = new Set<(from: string, to: string) => void>();

/** Runs `fn` when thread `from` goes because its message was taken back, to move what's kept for it to page `to`. */
export function onThreadTakenBack(
  fn: (from: string, to: string) => void,
): () => void {
  takenBackListeners.add(fn);

  return () => void takenBackListeners.delete(fn);
}

/** The new thread's page a taken back thread leaves behind. */
function pageOf(
  {thread, open}: TakenBack,
  state: AppState,
): string | undefined {
  if (!thread) return undefined;

  // Open, the window is on a blank thread now: the page it shows, which need not be the thread's own.
  if (
    open &&
    state.activeThreadId === null &&
    state.activeWorkspaceId === thread.workspaceId
  )
    return newThreadKey(
      state.activeWorkspaceId,
      state.activeWorktreeId,
      state.activePlacement,
      state.activeDraftParentId ?? null,
      state.activeDraftGroupId,
    );

  return newThreadKey(
    thread.workspaceId,
    thread.worktreeId ?? null,
    thread.placement ?? 'local',
    null,
    thread.workspaceGroupId,
  );
}

/**
 * Which of the threads the host has. The list a window is sent leaves threads out (the oldest of many, those of a
 * signed-out cloud account), so one missing from it is asked for by id. No answer, a host without the call or anything
 * but a list isn't a no.
 */
async function existing(
  host: DraftsHost,
  ids: string[],
): Promise<Set<string> | undefined> {
  const found = await host.existingThreads(ids);

  return Array.isArray(found) ? new Set(found) : undefined;
}

async function check(
  host: DraftsHost,
  state: AppState,
  takenBack: ReadonlyMap<string, TakenBack>,
  drop: boolean,
): Promise<void> {
  // A host with no project at all may be one that was reset or lost its data: it can't say what was deleted.
  if (state.workspaces.length === 0) return;
  const projects = new Set(state.workspaces.map(w => w.id));
  const listed = new Set(state.threads.map(t => t.id));
  const unlisted: string[] = [];

  for (const scope of draftScopes()) {
    if (scope.startsWith('new:')) {
      // A new thread's page has no thread to ask about: it's gone with its project, and projects are all listed.
      const page = parseNewThreadKey(scope);
      if (drop && page && !projects.has(page.workspaceId)) dropDrafts(scope);
    } else if (scope && !listed.has(scope)) unlisted.push(scope);
  }

  if (unlisted.length === 0) return;
  const has = await existing(host, unlisted);
  if (!has) return;

  for (const threadId of unlisted) {
    if (has.has(threadId)) continue;
    const back = takenBack.get(threadId);

    if (back && Date.now() - back.at < GOES_WITHIN) {
      const page = pageOf(back, state);
      // With no page known they stay where they are.
      if (!page) continue;
      // The app first, which moves the edits with the tabs; then whatever it didn't, as in a window without it.
      for (const fn of takenBackListeners) fn(threadId, page);
      adoptDrafts(threadId, page);
    } else if (drop) dropDrafts(threadId);
  }
}

/**
 * Checks the kept edits now and each time the host's workspace changes, as it does when any thread goes. With `drop`
 * off, nothing is dropped: edits are only moved.
 */
export function watchGoneThreads(
  host: DraftsHost,
  {drop}: {drop: boolean},
): () => void {
  const takenBack = new Map<string, TakenBack>();
  let last: AppState | undefined;
  let next: AppState | undefined;
  let checking = false;

  async function take(state: AppState): Promise<void> {
    last = next = state;
    // One check at a time; states that arrive meanwhile are covered by one more, of the latest.
    if (checking) return;
    checking = true;

    while (next) {
      const latest = next;
      next = undefined;
      await check(host, latest, takenBack, drop).catch((error: unknown) =>
        console.error("Couldn't check unsaved edits:", error),
      );
    }

    checking = false;
  }

  const offEvents = host.onEvent(event => {
    if (event.type === 'turn.started') takenBack.delete(event.sessionId);
    else if (event.type === 'turn.finished' && event.withdrawn)
      takenBack.set(event.sessionId, {
        at: Date.now(),
        thread: last?.threads.find(t => t.id === event.sessionId),
        open: last?.activeThreadId === event.sessionId,
      });
  });

  const offState = host.onAppStateChanged(state => void take(state));

  host
    .getAppState()
    .then(take, (error: unknown) =>
      console.error("Couldn't check unsaved edits:", error),
    );

  return () => {
    offEvents();
    offState();
  };
}
