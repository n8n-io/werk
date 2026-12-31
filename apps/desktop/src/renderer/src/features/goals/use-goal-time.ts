import {useEffect, useState} from 'react';

import type {GoalView} from './goal-text';

/** How long a goal has been worked on, pauses left out, ticking while it isn't paused. */
export function useGoalTime({
  id,
  startedAt,
  pausedAt,
}: Pick<GoalView, 'id' | 'startedAt' | 'pausedAt'>): number {
  const [clock, setClock] = useState(() => ({
    goal: {id, startedAt, pausedAt},
    now: Date.now(),
  }));

  // Resuming moves the start forward by the pause, during which the clock stood still. Move the clock with it, or the
  // time jumps back until the next tick.
  if (
    clock.goal.id !== id ||
    clock.goal.startedAt !== startedAt ||
    clock.goal.pausedAt !== pausedAt
  ) {
    const before = clock.goal;
    const moved = startedAt - before.startedAt;

    setClock({
      goal: {id, startedAt, pausedAt},
      now:
        before.id === id ? (before.pausedAt ?? clock.now) + moved : startedAt,
    });
  }

  const paused = pausedAt !== undefined;

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(
      () => setClock(c => ({...c, now: Date.now()})),
      1000,
    );

    return () => clearInterval(timer);
  }, [paused]);

  return (pausedAt ?? clock.now) - startedAt;
}
