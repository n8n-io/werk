import type {ThreadRoutine} from '@n8n-werk/protocol/host-api/thread-routines';
import {useEffect, useState} from 'react';

import {routineScheduleLabel} from '@/features/bots/run-routine';
import {host} from '@/lib/host';

/** A thread's own schedules, kept current as the host pushes changes. Empty until loaded, and for a new thread. */
export function useThreadRoutines(
  threadId: string | undefined,
): ThreadRoutine[] {
  const [state, setState] = useState<{
    threadId: string | undefined;
    list: ThreadRoutine[];
  }>({threadId, list: []});

  useEffect(() => {
    if (!threadId) return;
    let live = true;
    const refresh = () =>
      void host
        .listThreadRoutines(threadId)
        .then(list => live && setState({threadId, list}))
        .catch((err: unknown) => console.error(err));

    refresh();
    const off = host.onThreadRoutinesChanged(refresh);

    return () => {
      live = false;
      off();
    };
  }, [threadId]);

  // A list fetched for the thread shown before is left behind when the thread changes.
  return state.threadId === threadId ? state.list : [];
}

/** A schedule that will run, with when. */
export type Upcoming = ThreadRoutine & {at: number};

/** A thread's schedules that will run, with when: the ones the header clock and the Schedules panel list. */
export function upcomingRoutines(routines: ThreadRoutine[]): Upcoming[] {
  return routines.flatMap(r =>
    r.enabled && r.nextRunAt !== null ? [{...r, at: r.nextRunAt}] : [],
  );
}

/** How often the countdowns redraw with nothing else happening: they read in minutes. */
const CLOCK_MS = 30_000;

/** The time now, redrawn every half minute, so a countdown moves with nothing else happening. */
export function useClock(): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);

    return () => clearInterval(timer);
  }, []);

  return now;
}

/** When a schedule runs next, short: "in 25m", "at 4:30 PM", "Tue 9:00 AM", or a date further out. */
export function nextRunLabel(at: number, now = Date.now()): string {
  const minutes = Math.round((at - now) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `in ${minutes}m`;
  const when = new Date(at);
  const time = when.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (when.toDateString() === new Date(now).toDateString()) return `at ${time}`;
  if (at - now < 6 * 24 * 60 * 60_000)
    return `${when.toLocaleDateString(undefined, {weekday: 'short'})} ${time}`;

  return `${when.toLocaleDateString(undefined, {month: 'short', day: 'numeric'})} ${time}`;
}

/**
 * A schedule in plain words: "Once, today at 1:55 PM", "Once, Tue, Dec 15 at 9:00 AM", or a routine's
 * "Every weekday at 9:00 AM".
 */
export function scheduleWhenLabel(
  routine: Pick<ThreadRoutine, 'schedule' | 'enabled' | 'lastRunAt'>,
  now = Date.now(),
): string {
  // A non-breaking space keeps "AM"/"PM" on the same line as the time when the label wraps.
  return whenLabel(routine, now).replace(/ (AM|PM)\b/g, '\u00a0$1');
}

function whenLabel(
  routine: Pick<ThreadRoutine, 'schedule' | 'enabled' | 'lastRunAt'>,
  now: number,
): string {
  const {schedule} = routine;
  if (schedule.kind !== 'once') return routineScheduleLabel(routine);
  const [y, mo, d] = schedule.date.split('-').map(Number);
  const [h, m] = schedule.time.split(':').map(Number);
  const at = new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, m ?? 0);
  const time = at.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });

  if (at.toDateString() === new Date(now).toDateString())
    return `Once, today at ${time}`;

  return `Once, ${at.toLocaleDateString(undefined, {weekday: 'short', month: 'short', day: 'numeric'})} at ${time}`;
}
