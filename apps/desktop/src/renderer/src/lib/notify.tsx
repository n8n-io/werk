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
  timer: ReturnType<typeof setTimeout> | null;
}

const DURATION = 4000;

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

/** Shows a notice top right, or updates the one with the same id. Returns its id. */
export function showNotice({
  id,
  sticky,
  duration = DURATION,
  onDismiss,
  ...props
}: NoticeOptions): string | number {
  const noticeId = id ?? nextId++;
  const finiteDuration =
    sticky || !Number.isFinite(duration) ? undefined : duration;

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
    entries = [existing, ...entries.filter(e => e !== existing)];
    scheduleTimer(existing);
    emit();

    return noticeId;
  }

  const entry: InternalEntry = {
    id: noticeId,
    props: noticeProps,
    revision: 0,
    onDismiss,
    remaining: finiteDuration ?? null,
    startedAt: null,
    timer: null,
  };

  entries = [entry, ...entries];
  scheduleTimer(entry);
  emit();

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

let covered = false;

/** Hides the notices while something they must not sit on is open, e.g. a mod's prompt dialog. */
export function setNoticesCovered(next: boolean): void {
  if (covered === next) return;
  covered = next;
  for (const listener of listeners) listener();
}

function getCovered(): boolean {
  return covered;
}

/** Whether the notices are hidden for now; their timers wait meanwhile. */
export function useNoticesCovered(): boolean {
  return useSyncExternalStore(subscribeNotices, getCovered, getCovered);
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
