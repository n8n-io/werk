import {useSyncExternalStore} from 'react';

import type {NoticeProps, NoticeTone} from '@/components/ui/notice';

export type {NoticeAction, NoticeTone} from '@/components/ui/notice';

export interface NoticeOptions extends Omit<
  NoticeProps,
  'onDismiss' | 'duration' | 'paused' | 'revision'
> {
  /** Showing again with the same id updates that notice in place instead of adding another. */
  id?: string | number;
  /** Stays until dismissed. */
  sticky?: boolean;
  /** How long it shows when not sticky; 4s by default. */
  duration?: number;
  /** Its time starts once the user is in the window, so it's still there when they come back from another app. */
  waitForFocus?: boolean;
  /** Called once it goes, whether dismissed, timed out or replaced by `dismissNotice`. */
  onDismiss?: () => void;
}

export interface NoticeRecord {
  id: string | number;
  props: Omit<NoticeProps, 'onDismiss' | 'paused' | 'revision'>;
  revision: number;
}

interface InternalEntry extends NoticeRecord {
  onDismiss?: () => void;
  remaining: number | null;
  startedAt: number | null;
  /** How long it will show once the window has the focus; null when its time isn't waiting for that. */
  heldFor: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

const DURATION = 4000;
/** How many can wait for the user at once: a mod can go on sending while they're away for hours. */
const MAX_HELD = 20;

let nextId = 1;
let paused = false;
let entries: InternalEntry[] = [];
let snapshot: NoticeRecord[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  snapshot = entries.map(({id, props, revision}) => ({id, props, revision}));
  for (const listener of listeners) listener();
}

function clearTimer(entry: InternalEntry): void {
  if (entry.timer !== null) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
}

function scheduleTimer(entry: InternalEntry): void {
  clearTimer(entry);
  if (entry.remaining === null || paused) return;
  entry.startedAt = Date.now();
  entry.timer = setTimeout(() => {
    entry.timer = null;
    dismissNotice(entry.id);
  }, entry.remaining);
}

/** The user is back in the window: notices that waited for them start running out. */
function startHeld(): void {
  let changed = false;

  for (const entry of entries) {
    if (entry.heldFor === null) continue;
    entry.remaining = entry.heldFor;
    entry.props = {...entry.props, duration: entry.heldFor};
    entry.revision += 1;
    entry.heldFor = null;
    scheduleTimer(entry);
    changed = true;
  }

  if (changed) emit();
}

/** Lets go of the notices that have waited longest, past the most that can. */
function dropOldestHeld(): void {
  // Newest first, as they show.
  const held = entries.filter(e => e.heldFor !== null);
  for (const entry of held.slice(MAX_HELD)) dismissNotice(entry.id);
}

/** Shows a notice top right, or updates the one with the same id. Returns its id. */
export function showNotice({
  id,
  sticky,
  duration = DURATION,
  waitForFocus,
  onDismiss,
  ...props
}: NoticeOptions): string | number {
  const noticeId = id ?? nextId++;
  const fullDuration =
    sticky || !Number.isFinite(duration) ? undefined : duration;

  const held = Boolean(waitForFocus) && !document.hasFocus();
  const finiteDuration = held ? undefined : fullDuration;
  const heldFor = held ? (fullDuration ?? null) : null;
  // The same listener each time, so it's only added once.
  if (held) window.addEventListener('focus', startHeld);

  const noticeProps: NoticeRecord['props'] = {
    ...props,
    duration: finiteDuration,
  };

  const existing = entries.find(e => e.id === noticeId);

  if (existing) {
    existing.props = noticeProps;
    existing.onDismiss = onDismiss;
    existing.revision += 1;
    existing.remaining = finiteDuration ?? null;
    existing.startedAt = null;
    existing.heldFor = heldFor;
    entries = [existing, ...entries.filter(e => e !== existing)];
    scheduleTimer(existing);
    emit();
    dropOldestHeld();

    return noticeId;
  }

  const entry: InternalEntry = {
    id: noticeId,
    props: noticeProps,
    revision: 0,
    onDismiss,
    remaining: finiteDuration ?? null,
    startedAt: null,
    heldFor,
    timer: null,
  };

  entries = [entry, ...entries];
  scheduleTimer(entry);
  emit();
  dropOldestHeld();

  return noticeId;
}

export function dismissNotice(id: string | number): void {
  const idx = entries.findIndex(e => e.id === id);
  if (idx === -1) return;
  const [removed] = entries.splice(idx, 1);
  if (!removed) return;
  clearTimer(removed);
  entries = [...entries];
  emit();
  removed.onDismiss?.();
}

export function dismissAllNotices(): void {
  if (entries.length === 0) return;
  const removed = entries;
  entries = [];
  for (const entry of removed) clearTimer(entry);
  emit();
  for (const entry of removed) entry.onDismiss?.();
}

export function setNoticesPaused(next: boolean): void {
  if (paused === next) return;
  paused = next;
  const now = Date.now();

  if (paused) {
    for (const entry of entries) {
      if (entry.remaining !== null && entry.startedAt !== null) {
        entry.remaining = Math.max(
          0,
          entry.remaining - (now - entry.startedAt),
        );

        entry.startedAt = null;
      }

      clearTimer(entry);
    }
  } else {
    for (const entry of entries) {
      scheduleTimer(entry);
    }
  }
}

export function subscribeNotices(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): NoticeRecord[] {
  return snapshot;
}

export function useNotices(): NoticeRecord[] {
  return useSyncExternalStore(subscribeNotices, getSnapshot, getSnapshot);
}

/** Open notices by message, so a repeat bumps the count on the one showing instead of stacking a copy. */
const open = new Map<string, {id: string | number; count: number}>();

/**
 * A short message in the notices ("Kept in memory"). Doing the same thing again while it shows ("Kept in memory" × 3)
 * updates that notice with a count. Pass `error` for something that went wrong.
 */
export function notify(message: string, tone: NoticeTone = 'done'): void {
  const key = `${tone}\0${message}`;
  const prev = open.get(key);
  const count = (prev?.count ?? 0) + 1;

  const id = showNotice({
    id: prev?.id,
    tone,
    title: message,
    count,
    duration: tone === 'error' ? 8000 : DURATION,
    onDismiss: () => open.delete(key),
  });

  open.set(key, {id, count});
}
