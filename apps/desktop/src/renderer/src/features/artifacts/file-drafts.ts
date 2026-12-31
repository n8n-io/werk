import {useMemo, useSyncExternalStore} from 'react';

import type {LocalStore} from '../../lib/local-store';

/** Unsaved edits to a file open in a tab. A file with none has no draft: its tab shows what was read. */
export interface FileDraft {
  /** What the edits started from: the file as it was read, or last saved. */
  base: string;
  /** What's in the editor. */
  text: string;
  /** What the file holds now, when the agent changed it while it had unsaved edits: one of the two has to be picked. */
  theirs?: string;
  /** A file the user is creating: nothing is on disk until it's first saved, so it's unsaved even when empty. */
  created?: boolean;
  /** `created` by the user as a new file, not a file they were editing that went away: only with `created`. */
  isNew?: boolean;
}

/**
 * Drafts by thread and path, kept outside the tabs so switching threads (which unmounts their tabs) doesn't lose
 * them. Each is also written to this computer as it's edited, so a reload or a restart of the app brings it back.
 */
const drafts = new Map<string, FileDraft>();

/** Keys kept on this computer whose value couldn't be read: they're never opened, but go with their thread. */
const unread = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (scope: string, path: string) => `${scope}\n${path}`;

/** The least time between writes of drafts being typed in; a page that freezes loses no more than this. */
const WRITE_EVERY = 250;

/**
 * The most a draft (its text and the versions it's compared with) may hold to be kept: well past the largest file
 * the editor opens (5 MB). A larger one stays in memory only, and the user is told.
 */
export const MAX_KEPT_CHARS = 20_000_000;

let store: LocalStore | undefined;

let onNotKept: (path: string) => void = () => {};

/** Drafts changed since they were last written. */
const unwritten = new Set<string>();

/** Dropped drafts the store failed to delete, which would come back with a reload. */
const undeleted = new Set<string>();

/** Drafts the user was told aren't kept, so it's said once. */
const notKept = new Set<string>();
let cooling: ReturnType<typeof setTimeout> | undefined;

function lose(key: string, error?: unknown) {
  if (error) console.error("Couldn't keep unsaved edits:", error);
  if (notKept.has(key)) return;
  notKept.add(key);
  onNotKept(key.slice(key.indexOf('\n') + 1));
}

/** Brings what's stored for a key in line with what's in memory. */
function write(key: string) {
  unwritten.delete(key);
  const retried = undeleted.delete(key);
  const draft = drafts.get(key);

  if (!store) {
    if (draft) lose(key);

    return;
  }

  const size = draft
    ? draft.base.length + draft.text.length + (draft.theirs?.length ?? 0)
    : 0;

  if (draft && size <= MAX_KEPT_CHARS) {
    store.put(key, draft).then(
      () => notKept.delete(key),
      (error: unknown) => lose(key, error),
    );

    return;
  }

  // An older, smaller version mustn't come back in this one's place.
  store.delete(key).catch((error: unknown) => {
    console.error("Couldn't drop unsaved edits:", error);
    undeleted.add(key);
    // Once by itself, as a store that lost its connection opens a new one; then with the next write or as the page goes.
    if (!retried && !cooling) cool();
  });

  if (draft) lose(key);
  else notKept.delete(key);
}

function writeAll() {
  for (const key of [...unwritten, ...undeleted]) write(key);
}

function cool() {
  cooling = setTimeout(() => {
    cooling = undefined;
    const typing = unwritten.size > 0;
    writeAll();
    if (typing) cool();
  }, WRITE_EVERY);
}

/** Writes a changed draft at once, then at most every `WRITE_EVERY` while it keeps changing. */
function keepSoon(key: string) {
  unwritten.add(key);

  // A draft that's gone is forgotten at once: saved or discarded edits mustn't come back.
  if (!drafts.has(key)) write(key);
  else if (!cooling) {
    write(key);
    cool();
  }
}

// What's still waiting is written as the page goes. That lands for a file of ordinary size; for a large one (seen at
// 1 MB) the page is gone first, and a reload within `WRITE_EVERY` of typing loses what was typed since the last write.
globalThis.window?.addEventListener('pagehide', writeAll);

const isDraft = (v: unknown): v is FileDraft =>
  typeof v === 'object' &&
  v !== null &&
  typeof (v as FileDraft).base === 'string' &&
  typeof (v as FileDraft).text === 'string' &&
  ['string', 'undefined'].includes(typeof (v as FileDraft).theirs);

/** How long the store may take to answer: the window waits for it, and mustn't stay blank when it never does. */
const RESTORE_WITHIN = 3000;

/**
 * Brings back the drafts kept in `from`, and keeps them there from now on; called before the app renders. `notify`
 * hears of a file whose edits won't be kept. Resolves to the paths whose kept edits couldn't be read. Without `from`,
 * edits stay in memory only, and nobody is told.
 *
 * Rejects if the store can't be read in time. Nothing is written to it then, so what it holds isn't overwritten by
 * edits made without seeing it: it's there for the next reload, and until then new edits are in memory only.
 */
export async function restoreDrafts(
  from: LocalStore | undefined,
  notify: (path: string) => void = () => {},
): Promise<string[]> {
  if (!from) return [];
  onNotKept = notify;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("The unsaved edits weren't read in time.")),
      RESTORE_WITHIN,
    );
  });

  const kept = await Promise.race([from.all(), late]).finally(() =>
    clearTimeout(timer),
  );

  store = from;
  const unreadable: string[] = [];

  for (const [key, draft] of kept)
    if (!isDraft(draft)) {
      unread.add(key);
      unreadable.push(key.slice(key.indexOf('\n') + 1));
    } else if (!drafts.has(key)) drafts.set(key, draft);

  emit();

  return unreadable;
}

function emit() {
  version++;
  for (const l of listeners) l();
}

export function getDraft(scope: string, path: string): FileDraft | undefined {
  return drafts.get(keyOf(scope, path));
}

/**
 * Sets a file's draft, or drops it (null); a draft with nothing unsaved and nothing to pick is dropped too, unless
 * it's a new file's, which is unsaved until it's on disk.
 */
export function setDraft(
  scope: string,
  path: string,
  draft: FileDraft | null,
): void {
  const key = keyOf(scope, path);
  const keep =
    draft &&
    (draft.text !== draft.base ||
      draft.theirs !== undefined ||
      !!draft.created);

  if (!keep && !drafts.has(key)) return;
  if (keep) drafts.set(key, draft);
  else drafts.delete(key);
  keepSoon(key);
  emit();
}

/** Starts a new file the user named: an empty draft, with nothing on disk until it's saved. A draft it has is kept. */
export function startNewFile(scope: string, path: string): void {
  if (getDraft(scope, path)) return;
  setDraft(scope, path, {base: '', text: '', created: true, isNew: true});
}

/**
 * Moves one key's drafts to another, with the tabs: a new thread's page to the thread it started, or a thread whose
 * message was taken back to the page again. Returns the paths given a new name, which have no tab yet.
 */
export function adoptDrafts(from: string, to: string): string[] {
  const prefix = `${from}\n`;
  // Picked out first, since the moved ones are added to the map being read.
  const moving = [...drafts.keys()].filter(k => k.startsWith(prefix));
  const renamed: string[] = [];
  if (moving.length === 0) return renamed;

  for (const key of moving) {
    let draft = drafts.get(key)!;
    drafts.delete(key);
    let path = key.slice(prefix.length);

    // A page a message was taken back to may have its own edits to the file: these go beside it, as a new file.
    while (
      drafts.has(keyOf(to, path)) &&
      drafts.get(keyOf(to, path))?.text !== draft.text
    ) {
      // ".env" keeps its whole name, as one with no extension does.
      path = path.replace(/([^/])(\.[^./]*)?$/, '$1 (taken back)$2');
      draft = {base: '', text: draft.text, created: true};
    }

    if (path !== key.slice(prefix.length)) renamed.push(path);

    const moved = keyOf(to, path);
    drafts.set(moved, draft);
    write(moved);
    write(key);
  }

  emit();

  return renamed;
}

/** The threads and new thread pages that edits are kept for. */
export function draftScopes(): string[] {
  const keys = [...drafts.keys(), ...unread];

  return [...new Set(keys.map(k => k.slice(0, k.indexOf('\n'))))];
}

/** Forgets a deleted thread's drafts. */
export function dropDrafts(scope: string): void {
  const prefix = `${scope}\n`;

  const going = [...new Set([...drafts.keys(), ...unread])].filter(k =>
    k.startsWith(prefix),
  );

  if (going.length === 0) return;

  for (const key of going) {
    drafts.delete(key);
    unread.delete(key);
    write(key);
  }

  emit();
}

function subscribe(fn: () => void) {
  listeners.add(fn);

  return () => listeners.delete(fn);
}

const snapshot = () => version;

/** A file's draft, re-rendering when it changes. */
export function useDraft(scope: string, path: string): FileDraft | undefined {
  useSyncExternalStore(subscribe, snapshot);

  return getDraft(scope, path);
}

/** The paths with unsaved edits in a thread, for the tabs' dots and the question on closing one. */
export function useDirtyPaths(scope: string | null): ReadonlySet<string> {
  const v = useSyncExternalStore(subscribe, snapshot);

  return useMemo(() => {
    void v;
    if (!scope) return new Set();
    const prefix = `${scope}\n`;

    return new Set(
      [...drafts.keys()]
        .filter(k => k.startsWith(prefix))
        .map(k => k.slice(prefix.length)),
    );
  }, [scope, v]);
}

/** Paths of user-created files in a thread that have not been saved to disk yet. */
export function useCreatedPaths(scope: string | null): ReadonlySet<string> {
  const v = useSyncExternalStore(subscribe, snapshot);

  return useMemo(() => {
    void v;
    if (!scope) return new Set();
    const prefix = `${scope}\n`;

    return new Set(
      [...drafts.entries()]
        .filter(([k, d]) => k.startsWith(prefix) && d.created)
        .map(([k]) => k.slice(prefix.length)),
    );
  }, [scope, v]);
}

/**
 * A draft set against what the disk holds now, null for no file: null when the disk has the user's text, with `theirs`
 * when it holds something else than the edits started from, and one of the two has to be picked.
 *
 * A file that went away under unsaved edits is `created` anew by saving them. It keeps its `base`, so when it comes
 * back (a branch switched and switched back) it's the file it was, not one somebody else made.
 */
export function withDisk(
  draft: FileDraft,
  disk: string | null,
): FileDraft | null {
  if (disk === draft.text) return null;
  const theirs = disk === null || disk === draft.base ? undefined : disk;
  const isNew = !!draft.isNew && (disk === null || theirs !== undefined);
  const created = disk === null || isNew;

  return theirs === draft.theirs && created === !!draft.created
    ? draft
    : {base: draft.base, text: draft.text, theirs, created, isNew};
}

/** The lines of `after` that differ from `before`, as one range from the first change to the last; null if none. */
export function changedLines(
  before: string,
  after: string,
): {start: number; end: number} | null {
  if (before === after) return null;
  const a = before.split('\n');
  const b = after.split('\n');
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  // Lines only removed leave nothing to mark but the line after the gap.
  const start = Math.min(head + 1, b.length);

  return {start, end: Math.max(start, b.length - tail)};
}
