import type {ThreadSummary, Workspace} from '@n8n-werk/protocol/host-api/types';
import {useEffect} from 'react';

import {reducedMotion} from '@/lib/accessibility';
import {host} from '@/lib/host';
import {dismissNotice, showNotice} from '@/lib/notify';
import type {ShortcutId} from '@/lib/shortcuts';
import {remeasureGlide} from '@/lib/use-glide';

/** The workspace as the app last showed it: the archived threads' titles, and which one was open. */
let shown: Workspace | null = null;

/** Keeps the workspace the app shows, so an archive's notice can name the threads and undo can reopen the open one. */
export function useArchiveWorkspace(workspace: Workspace | null): void {
  useEffect(() => {
    shown = workspace;
  }, [workspace]);
}

/** The threads the sidebar lists now, top to bottom: Home's Recent or the shown project's Threads. */
let listed: readonly string[] = [];

/**
 * Keeps the sidebar's list as the order archiving moves through. Home and a project's column each call it with what
 * they show, so archiving the open thread from anywhere (a row, the changes bar, the tab's menu) opens the row below
 * it there, the way the list the user sees reads.
 */
export function useArchiveOrder(threads: readonly ThreadSummary[]): void {
  useEffect(() => {
    const ids = threads.map(t => t.id);
    listed = ids;

    return () => {
      if (listed === ids) listed = [];
    };
  }, [threads]);
}

/**
 * The thread that opens when `ids` are archived while one of them is open: the first row below them in the sidebar's
 * list, the nearest above when they were last, null when nothing is left. Undefined when the list doesn't show them,
 * so the host picks from the thread's project.
 */
function nextAfter(ids: readonly string[]): string | null | undefined {
  const gone = new Set(ids);
  const first = listed.findIndex(id => gone.has(id));
  if (first === -1) return undefined;
  const last = listed.findLastIndex(id => gone.has(id));
  const below = listed.slice(last + 1).find(id => !gone.has(id));
  const above = listed.slice(0, first).findLast(id => !gone.has(id));

  return below ?? above ?? null;
}

/**
 * The thread that opens when a new thread's page, listed above the sidebar's threads, is archived while open: the
 * first listed thread `near` picks (its own place's, in a project's column), else the list's first. Undefined when
 * the list is empty.
 */
export function listedBelowDraft(
  near?: (thread: ThreadSummary) => boolean,
): string | undefined {
  const threads = shown?.threads ?? [];
  const own =
    near &&
    listed.find(id => {
      const t = threads.find(x => x.id === id);

      return t ? near(t) : false;
    });

  return own || listed[0];
}

/**
 * Keys whose draft row was just added by user action (opening a new thread or undoing an archive), so it folds open
 * even when its `DraftItem` mounts freshly (e.g. on Home, where `drafts` only renders listed items). Already-listed
 * drafts mounted on view switch or app launch aren't in here and appear in place.
 */
const freshlyOpened = new Set<string>();

/** Mark `key` to fold open on mount, matching `closeRows` in reverse. */
export function markFreshlyOpened(key: string): void {
  freshlyOpened.add(key);
  // Clear on the next frame so a key opened while its view was hidden doesn't animate much later when switched to.
  requestAnimationFrame(() => freshlyOpened.delete(key));
}

/** Whether `key` was just opened this frame and should fold in. */
export function isFreshlyOpened(key: string): boolean {
  return freshlyOpened.has(key);
}

/**
 * New threads' page keys whose message just went out. Their row stays as it was (its text, its place) until the thread
 * it became takes its place, rather than reading "New thread" or folding shut in between.
 */
const sentDrafts = new Set<string>();

/** Mark `key`'s page as just sent; it clears itself once the thread is shown, or after a few seconds if it never is. */
export function markDraftSent(key: string): void {
  sentDrafts.add(key);
  setTimeout(() => sentDrafts.delete(key), 5000);
}

/** Whether `key`'s page was just sent. */
export function isDraftSent(key: string): boolean {
  return sentDrafts.has(key);
}

/** Forget that `key`'s page was sent, once its row has given way to the thread. */
export function clearDraftSent(key: string): void {
  sentDrafts.delete(key);
}

/** How long a row takes to fold shut on archive, or open in when a new draft appears. */
const ROW_MOTION_DURATION = 90;

/**
 * The space that goes with `row`: the list's gap next to it, or, for a list's only row, the list's own margins when
 * the list hides once empty. Folding it shut with the row keeps the rows below from jumping by it when the row goes.
 */
function spaceWith(row: HTMLElement): {
  side: 'marginTop' | 'marginBottom';
  shut: number;
} {
  const list = row.parentElement;
  const side = row.nextElementSibling ? 'marginBottom' : 'marginTop';

  if (!list) return {side, shut: 0};
  const style = getComputedStyle(list);

  if (row.nextElementSibling || row.previousElementSibling)
    return {side, shut: parseFloat(style.rowGap) || 0};

  if (!list.classList.contains('empty:hidden')) return {side, shut: 0};

  return {
    side,
    shut:
      (parseFloat(style.marginTop) || 0) +
      (parseFloat(style.marginBottom) || 0),
  };
}

/**
 * Folds a row open from 0px to its natural height, matching `closeRows` in reverse. Safe to call in `useLayoutEffect`
 * right after a newly opened draft row mounts; with reduced motion on, does nothing.
 */
export function openRow(row: HTMLElement): () => void {
  if (reducedMotion()) return () => {};

  const height = row.offsetHeight;

  if (height === 0) return () => {};

  const {side, shut} = spaceWith(row);

  row.style.overflow = 'hidden';
  const anim = row.animate(
    [
      {height: '0px', opacity: 0, [side]: `${-shut}px`},
      {height: `${height}px`, opacity: 1, [side]: '0px'},
    ],
    {
      duration: ROW_MOTION_DURATION,
      easing: 'cubic-bezier(0, 0, 0.2, 1)',
    },
  );

  const restore = () => {
    row.style.overflow = '';
  };

  // The rows below have moved down for it; their lists measure them where they are now.
  void anim.finished.then(() => {
    restore();
    remeasureGlide();
  }, restore);

  return () => {
    anim.cancel();
    restore();
  };
}

/**
 * Folds the sidebar's rows for `ids` (threads' ids, or new threads' page keys, marked `data-archive-row`) shut, so an
 * archived row closes rather than vanishing; resolves once they're shut. Rows not shown, or reduced motion on, resolve
 * at once. They stay shut until the list drops them.
 */
export async function closeRows(ids: readonly string[]): Promise<void> {
  if (reducedMotion()) return;
  const matched = ids
    .flatMap(id => [
      ...document.querySelectorAll<HTMLElement>(
        `[data-archive-row="${CSS.escape(id)}"]`,
      ),
    ])
    // Skip rows inside hidden/unlaid-out containers (e.g. mobile's kept-mounted root screen):
    // animating a display:none element can hang `Animation.finished` on WebKit/mobile browsers.
    .filter(row => row.offsetHeight > 0);

  // A child thread's row lives inside its parent's <li>; folding the parent already folds it shut.
  const rows = matched.filter(
    row => !matched.some(other => other !== row && other.contains(row)),
  );

  if (rows.length === 0) return;

  await Promise.all(
    rows.map(row => {
      row.style.overflow = 'hidden';
      // The space that goes with the row closes too, or the rows below jump by it when the row goes.
      const {side, shut} = spaceWith(row);

      const finished = row
        .animate(
          [
            {height: `${row.offsetHeight}px`, opacity: 1, [side]: '0px'},
            {height: '0px', opacity: 0, [side]: `${-shut}px`},
          ],
          {
            duration: ROW_MOTION_DURATION,
            easing: 'cubic-bezier(0.4, 0, 1, 1)',
            fill: 'forwards',
          },
        )
        .finished.catch(() => undefined);

      // Guard against a stalled Web Animations finish promise blocking the archive RPC.
      return Promise.race([
        finished,
        new Promise<void>(resolve =>
          setTimeout(resolve, ROW_MOTION_DURATION + 150),
        ),
      ]);
    }),
  );

  // The rows below have already closed the gap; their lists mustn't slide them up again when the row goes.
  remeasureGlide();

  // A row the list kept after all (the archive failed) opens back up.
  setTimeout(() => {
    for (const row of rows) {
      if (!row.isConnected) continue;
      row.style.overflow = '';
      row.getAnimations().forEach(a => a.cancel());
    }
  }, 3000);
}

/**
 * Archives the threads (or brings them back with `false`); every archive action goes through here. Archiving shows a
 * notice with Undo, which brings them back and reopens the one that was open.
 */
const sameThreadPlace = (a: ThreadSummary, b: ThreadSummary) =>
  a.projectId === b.projectId &&
  (a.worktreeId ?? null) === (b.worktreeId ?? null) &&
  (a.placement ?? 'local') === (b.placement ?? 'local');

/** Expands `ids` with every non-archived same-place descendant thread (transitively via `startedBy`). */
function expandWithSubthreads(
  threads: readonly ThreadSummary[],
  ids: readonly string[],
): string[] {
  const byId = new Map<string, ThreadSummary>();
  for (const t of threads) byId.set(t.id, t);

  const byParent = new Map<string, ThreadSummary[]>();

  for (const t of threads) {
    if (!t.startedBy) continue;
    const parent = byId.get(t.startedBy);
    if (!parent || !sameThreadPlace(parent, t)) continue;
    let kids = byParent.get(t.startedBy);

    if (!kids) {
      kids = [];
      byParent.set(t.startedBy, kids);
    }

    kids.push(t);
  }

  const seen = new Set<string>();
  const result: string[] = [];
  const queue: string[] = [];

  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(id);
    queue.push(id);
  }

  for (let i = 0; i < queue.length; i++) {
    const kids = byParent.get(queue[i]!);
    if (!kids) continue;

    for (const kid of kids) {
      if (seen.has(kid.id)) continue;
      seen.add(kid.id);
      if (!kid.archivedAt) result.push(kid.id);
      queue.push(kid.id);
    }
  }

  return result;
}

export async function archiveThreads(
  ids: readonly string[],
  archived = true,
): Promise<void> {
  const before = shown;
  const targets =
    archived && before ? expandWithSubthreads(before.threads, ids) : [...ids];

  if (archived) await closeRows(targets);
  await host.archiveThreads(
    targets,
    archived,
    archived ? nextAfter(targets) : undefined,
  );

  if (archived && targets.length > 0) showUndo(targets, before);
}

const UNDO_DURATION = 6000;
const UNDO_SHORTCUT: ShortcutId = 'undo-archive';

function showUndo(ids: readonly string[], before: Workspace | null): void {
  const open = before?.activeThreadId;
  const reopen = open && ids.includes(open) ? open : null;
  const title =
    ids.length === 1
      ? before?.threads.find(t => t.id === ids[0])?.title
      : undefined;

  const id = showNotice({
    tone: 'done',
    title:
      ids.length === 1 ? 'Thread archived' : `${ids.length} threads archived`,
    lines: title ? [title] : undefined,
    duration: UNDO_DURATION,
    actions: [
      {
        label: 'Undo',
        shortcut: UNDO_SHORTCUT,
        onClick: () => {
          dismissNotice(id);
          void host
            .archiveThreads([...ids], false)
            .then(() => (reopen ? host.openThread(reopen) : undefined));
        },
      },
    ],
  });
}
