import {
  MAX_MESSAGE_REFERENCES,
  MessageReference,
  MessageReferenceList,
} from '@n8n-werk/protocol';
import {useSyncExternalStore} from 'react';

import {markFreshlyOpened} from '@/lib/archive';
import {viewState} from '@/lib/view-state';

import {hasDraftContent} from './join-drafts';
import {appendText, type Segment} from './segments';

export {hasDraftContent};

/** Where unsent text is kept between runs of the app, in the host's view state. */
const KEY = 'drafts';

/** When each draft was last opened or typed in, keyed the same way, in the host's view state. */
const AT_KEY = 'draftsAt';

/** Structured reference chips attached to unsent drafts, keyed the same way, kept across reloads. */
const REFS_KEY = 'draftRefs';

/** How many threads' drafts are kept; the ones typed in longest ago drop out first. */
const MAX_DRAFTS = 100;

/** How long typing has to pause before the drafts are written out. */
const WRITE_DELAY = 300;

/** Text runs, link chips and mentions survive a restart; image chips don't, as their images aren't kept. */
const isKept = (s: unknown): s is Segment =>
  typeof s === 'string' ||
  (typeof s === 'object' &&
    s !== null &&
    (typeof (s as {literal?: unknown}).literal === 'string' ||
      typeof (s as {url?: unknown}).url === 'string' ||
      typeof (s as {mention?: {target?: unknown}}).mention?.target ===
        'string'));

/** A new thread's page, keyed per place, listed only while it has text or attachments. */
const isNewThread = (key: string) => key.startsWith('new:');

function read(): Map<string, Segment[]> {
  const parsed = viewState.get(KEY);
  if (typeof parsed !== 'object' || parsed === null) return new Map();

  return new Map(
    Object.entries(parsed).flatMap(([k, list]) => {
      const kept = Array.isArray(list) ? list.filter(isKept) : [];

      return hasDraftContent(kept) ? [[k, kept] as const] : [];
    }),
  );
}

function readAt(): Map<string, number> {
  const parsed = viewState.get(AT_KEY);
  if (typeof parsed !== 'object' || parsed === null) return new Map();

  return new Map(
    Object.entries(parsed).flatMap(([k, ms]) =>
      typeof ms === 'number' && Number.isFinite(ms) ? [[k, ms] as const] : [],
    ),
  );
}

function readRefs(): Map<string, MessageReference[]> {
  const parsed = viewState.get(REFS_KEY);
  if (typeof parsed !== 'object' || parsed === null) return new Map();

  return new Map(
    Object.entries(parsed).flatMap(([k, list]) => {
      if (!Array.isArray(list)) return [];
      const valid: MessageReference[] = [];

      for (const item of list) {
        const res = MessageReference.safeParse(item);
        if (res.success) valid.push(res.data);
      }

      return valid.length
        ? [[k, valid.slice(0, MAX_MESSAGE_REFERENCES)] as const]
        : [];
    }),
  );
}

/** Read once view state has loaded, which is before anything renders. */
let loaded: Map<string, Segment[]> | undefined;
let loadedAt: Map<string, number> | undefined;
let loadedRefs: Map<string, MessageReference[]> | undefined;
const drafts = () => (loaded ??= read());
const timestamps = () => (loadedAt ??= readAt());
const draftRefs = () => (loadedRefs ??= readRefs());

/** Attachment counts per draft key, kept in memory (attachments don't survive restarts). */
const attachmentCounts = new Map<string, number>();

/** Monotonic revision counters per draft key so async callers can detect concurrent edits. */
const revisions = new Map<string, number>();

const bumpRevision = (key: string) => {
  revisions.set(key, (revisions.get(key) ?? 0) + 1);
};

const hasAttachments = (key: string) => (attachmentCounts.get(key) ?? 0) > 0;
const hasReferences = (key: string) => (draftRefs().get(key)?.length ?? 0) > 0;

/** True when `key` has unsent text/chips, pending references, or pending attachments. */
const hasDraft = (key: string): boolean => {
  const list = drafts().get(key);

  return (
    (list !== undefined && hasDraftContent(list)) ||
    hasAttachments(key) ||
    hasReferences(key)
  );
};

function keep() {
  const kept = [...drafts()]
    .map(([k, list]) => [k, list.filter(isKept)] as const)
    .filter(([, list]) => hasDraftContent(list))
    .slice(-MAX_DRAFTS);

  const keptRefs = [...draftRefs()]
    .filter(([, list]) => list.length > 0)
    .slice(-MAX_DRAFTS);

  const keptKeys = new Set([
    ...kept.map(([k]) => k),
    ...keptRefs.map(([k]) => k),
  ]);

  const keptAt = [...timestamps()].filter(([k]) => keptKeys.has(k));

  viewState.set(
    KEY,
    kept.length ? Object.fromEntries(kept) : undefined,
    WRITE_DELAY,
  );

  viewState.set(
    REFS_KEY,
    keptRefs.length ? Object.fromEntries(keptRefs) : undefined,
    WRITE_DELAY,
  );

  viewState.set(
    AT_KEY,
    keptAt.length ? Object.fromEntries(keptAt) : undefined,
    WRITE_DELAY,
  );
}

/** What reads a draft as it's typed: the sidebar's rows for new threads being shaped. */
const listeners = new Set<() => void>();

const notify = () => {
  for (const l of listeners) l();
};

// Another window or device typed: its drafts show up on threads opened after.
viewState.subscribe(KEY, () => {
  const prev = loaded;
  const next = read();
  loaded = next;

  if (prev) {
    const keys = new Set([...prev.keys(), ...next.keys()]);

    for (const k of keys) {
      if (JSON.stringify(prev.get(k)) !== JSON.stringify(next.get(k))) {
        bumpRevision(k);
      }
    }
  }

  notify();
});

viewState.subscribe(AT_KEY, () => {
  loadedAt = undefined;
  notify();
});

viewState.subscribe(REFS_KEY, () => {
  const prev = loadedRefs;
  const next = readRefs();
  loadedRefs = next;

  if (prev) {
    const keys = new Set([...prev.keys(), ...next.keys()]);

    for (const k of keys) {
      if (JSON.stringify(prev.get(k)) !== JSON.stringify(next.get(k))) {
        bumpRevision(k);
      }
    }
  }

  notify();
});

/** Unsent text per thread (with its link chips), kept across switching threads and restarts. */
export const keptDrafts = {
  get: (key: string): Segment[] | undefined => drafts().get(key),
  /** Structured references currently attached to this draft key. */
  getReferences: (key: string): MessageReference[] =>
    draftRefs().get(key) ?? [],
  /** Whether this key has unsent text/chips, pending references, or pending attachments. */
  has: (key: string): boolean => hasDraft(key),
  /** How many attachments are currently pending for this key. */
  attachments: (key: string): number => attachmentCounts.get(key) ?? 0,
  /** When this draft was last typed in or had an attachment added, in ms since epoch, if known. */
  at: (key: string): number | undefined => timestamps().get(key),
  /** Monotonic revision number for `key` that changes whenever text, attachments, or references change. */
  revision: (key: string): number => revisions.get(key) ?? 0,
  set(key: string, segments: Segment[], at = Date.now()): void {
    const had = hasDraft(key);
    const hasText = hasDraftContent(segments);
    // Newest last, so the oldest drop out first.
    drafts().delete(key);

    if (hasText) {
      drafts().set(key, segments);
      timestamps().set(key, at);
    } else if (!hasAttachments(key) && !hasReferences(key)) {
      timestamps().delete(key);
    }

    if (isNewThread(key) && !had && hasDraft(key)) markFreshlyOpened(key);

    bumpRevision(key);
    keep();
    // Set from inside the composer's state update, so readers hear of it once that render is done.
    queueMicrotask(notify);
  },
  /** Tracks pending attachments for `key`, so an attachment-only new thread stays listed until removed. */
  setAttachments(key: string, count: number, at = Date.now()): void {
    const prev = attachmentCounts.get(key) ?? 0;
    if (prev === count) return;
    const had = hasDraft(key);
    attachmentCounts.delete(key);

    if (count > 0) {
      attachmentCounts.set(key, count);
      timestamps().set(key, at);
    } else if (!hasDraft(key)) {
      timestamps().delete(key);
    }

    if (isNewThread(key) && !had && hasDraft(key)) markFreshlyOpened(key);

    bumpRevision(key);
    queueMicrotask(notify);
  },
  /** Sets the structured references attached to this draft key (deduped by id, bounded to MAX_MESSAGE_REFERENCES). */
  setReferences(
    key: string,
    references: readonly MessageReference[],
    at = Date.now(),
  ): void {
    const had = hasDraft(key);
    draftRefs().delete(key);

    if (references.length > 0) {
      const seen = new Set<string>();
      const next: MessageReference[] = [];

      for (const ref of references) {
        if (seen.has(ref.id)) continue;
        seen.add(ref.id);
        next.push(ref);
        if (next.length >= MAX_MESSAGE_REFERENCES) break;
      }

      if (next.length > 0) {
        draftRefs().set(key, next);
        timestamps().set(key, at);
      }
    } else if (!hasDraft(key)) {
      timestamps().delete(key);
    }

    if (isNewThread(key) && !had && hasDraft(key)) markFreshlyOpened(key);

    bumpRevision(key);
    keep();
    queueMicrotask(notify);
  },
  /** A new thread's page is done with: archived, or its message sent. */
  drop(key: string): void {
    const removedDraft = drafts().delete(key);
    const removedAttachments = attachmentCounts.delete(key);
    const removedRefs = draftRefs().delete(key);
    if (!removedDraft && !removedAttachments && !removedRefs) return;
    timestamps().delete(key);
    bumpRevision(key);
    keep();
    queueMicrotask(notify);
  },
};

const subscribe = (l: () => void) => {
  listeners.add(l);

  return () => void listeners.delete(l);
};

/** One key's unsent text, kept up to date as it's typed anywhere. */
export function useKeptDraft(key: string): Segment[] | undefined {
  return useSyncExternalStore(subscribe, () => drafts().get(key));
}

/** Whether a key currently has unsent text/chips or pending attachments. */
export function useHasDraft(key: string): boolean {
  return useSyncExternalStore(subscribe, () => hasDraft(key));
}

/** Whether a key currently has pending attachments (count > 0). */
export function useDraftAttachmentCount(key: string): number {
  return useSyncExternalStore(subscribe, () => attachmentCounts.get(key) ?? 0);
}

/** When one key's draft was last edited, in ms since epoch, if known. */
export function useKeptDraftAt(key: string): number | undefined {
  return useSyncExternalStore(subscribe, () => timestamps().get(key));
}

/** Fired when a new thread's page is archived; `detail` is its key. Its box and attachments start over. */
const RESET_DRAFT_EVENT = 'n8n-werk:reset-draft';

/** Archives a new thread being shaped: its kept text goes, and its page (open or not) starts over empty. */
export function resetNewThread(key: string): void {
  keptDrafts.drop(key);
  window.dispatchEvent(new CustomEvent(RESET_DRAFT_EVENT, {detail: key}));
}

/** Runs `fn` with the key of each new thread's page that's archived. */
export function onResetDraft(fn: (key: string) => void): () => void {
  const listener = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener(RESET_DRAFT_EVENT, listener);

  return () => window.removeEventListener(RESET_DRAFT_EVENT, listener);
}

/** Fired when text is put in a page's box from outside it; `detail` is its key. The box reads it again. */
const FILL_DRAFT_EVENT = 'n8n-werk:fill-draft';

/** Puts `text` (and optional structured `references`) in a thread's box, after anything already typed there, and only once. */
export function fillDraft(
  key: string,
  text: string,
  references?: readonly MessageReference[],
): void {
  let mergedRefs: MessageReference[] | undefined;

  if (references?.length) {
    const existing = keptDrafts.getReferences(key);
    const merged = [...existing];
    const seen = new Set(existing.map(r => r.id));

    for (const ref of references) {
      if (seen.has(ref.id)) continue;
      seen.add(ref.id);
      merged.push(ref);
    }

    const parsed = MessageReferenceList.safeParse(merged);

    if (!parsed.success) {
      const reason =
        parsed.error.issues[0]?.message ??
        'Combined references exceed the per-message limit.';

      throw new Error(reason);
    }

    mergedRefs = parsed.data;
  }

  const had = keptDrafts.get(key) ?? [];
  const next = text ? appendText(had, text) : had;
  if (next !== had) keptDrafts.set(key, next);
  if (mergedRefs) keptDrafts.setReferences(key, mergedRefs);

  window.dispatchEvent(new CustomEvent(FILL_DRAFT_EVENT, {detail: key}));
}

/** Replaces (or clears when empty) the draft text for `key` and refreshes any open composer box. */
export function replaceDraft(key: string, text: string): void {
  keptDrafts.set(key, text ? [text] : []);
  window.dispatchEvent(new CustomEvent(FILL_DRAFT_EVENT, {detail: key}));
}

/** Runs `fn` with the key of each box filled from outside. */
export function onFillDraft(fn: (key: string) => void): () => void {
  const listener = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener(FILL_DRAFT_EVENT, listener);

  return () => window.removeEventListener(FILL_DRAFT_EVENT, listener);
}

/** The last list of new threads' keys handed out, so a read with nothing changed returns the same array. */
let newKeys: string[] = [];

const readNewKeys = () => {
  const keys = new Set<string>();
  for (const k of drafts().keys())
    if (isNewThread(k) && hasDraft(k)) keys.add(k);
  for (const k of attachmentCounts.keys())
    if (isNewThread(k) && hasDraft(k)) keys.add(k);
  for (const k of draftRefs().keys())
    if (isNewThread(k) && hasDraft(k)) keys.add(k);

  const next = [...keys].sort(
    (a, b) => (timestamps().get(b) ?? 0) - (timestamps().get(a) ?? 0),
  );

  if (next.length !== newKeys.length || next.some((k, i) => k !== newKeys[i]))
    newKeys = next;

  return newKeys;
};

/** The keys of new threads' pages with unsent text or attachments, most recently edited first. */
export function useNewThreadDraftKeys(): string[] {
  return useSyncExternalStore(subscribe, readNewKeys);
}
