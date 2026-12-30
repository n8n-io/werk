import type {GoalUpdate} from '@n8n-werk/protocol';
import {
  ChevronDownIcon,
  ClockIcon,
  LoaderIcon,
  PauseIcon,
  PlayIcon,
  TargetIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useState} from 'react';

import {
  ComposerTab,
  TAB_ACTION,
  TAB_ACTION_PRIMARY,
  TAB_ICON_ACTION_LAST,
  TabIconAction,
} from '@/components/composer-tab';
import {cn} from '@/lib/utils';

import {goalStats, goalStatus, type GoalView} from './goal-text';

/** The strip above the composer while the thread has a goal: what it is, how it's going, and pausing or ending it. */
export function GoalBar({
  goal,
  checks,
  waitingOnUser,
  open,
  onOpenChange,
  onAction,
}: {
  goal: GoalView;
  /** What its checks found, oldest first. */
  checks: readonly GoalUpdate[];
  /** A card waits for the user's answer. */
  waitingOnUser: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onAction: (action: 'pause' | 'resume' | 'clear') => void;
}): React.JSX.Element {
  const paused = goal.state === 'paused';
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);

    return () => clearInterval(timer);
  }, [paused]);

  const Icon = paused
    ? PauseIcon
    : goal.checking
      ? LoaderIcon
      : goal.state === 'waiting'
        ? ClockIcon
        : TargetIcon;

  return (
    <ComposerTab
      className={cn(
        paused &&
          'border-warning-ink/30 bg-[color-mix(in_srgb,var(--color-warning-soft)_16%,var(--color-surface))]',
      )}
    >
      <div className="flex items-center gap-1.5 py-1.5 pr-2 pl-4">
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? 'Hide goal details' : 'Show goal details'}
          onClick={() => onOpenChange(!open)}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left"
        >
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <Icon
              size={12}
              className={cn(
                'shrink-0 text-muted-ink',
                goal.checking && 'animate-spin',
              )}
            />
            <span className="shrink-0 text-muted-ink">Goal</span>
            <span className="min-w-0 truncate font-medium text-ink">
              {goal.condition}
            </span>
            <ChevronDownIcon
              size={12}
              className={cn(
                'shrink-0 text-muted-soft transition-transform',
                open && 'rotate-180',
              )}
            />
          </span>
          <span
            role="status"
            className="w-full truncate pl-[18px] text-muted-ink"
          >
            {goalStatus(goal, waitingOnUser)}
          </span>
        </button>
        <span className="shrink-0 px-1 text-muted-soft tabular-nums max-md:hidden">
          {goalStats({
            ...goal,
            elapsedMs: (goal.pausedAt ?? now) - goal.startedAt,
          })}
        </span>
        {paused ? (
          <button
            type="button"
            className={cn(TAB_ACTION, TAB_ACTION_PRIMARY)}
            onClick={() => onAction('resume')}
          >
            <PlayIcon size={12} />
            Resume
          </button>
        ) : (
          <TabIconAction
            label="Pause the goal"
            tooltip="Pause the goal. A running turn finishes first."
            onClick={() => onAction('pause')}
          >
            <PauseIcon size={12} />
          </TabIconAction>
        )}
        <TabIconAction
          label="Clear the goal"
          className={TAB_ICON_ACTION_LAST}
          onClick={() => onAction('clear')}
        >
          <XIcon size={13} />
        </TabIconAction>
      </div>
      {open && (
        <div className="mx-2 mb-1.5 flex max-h-48 flex-col gap-2 overflow-y-auto rounded-lg border border-hairline/80 bg-floor/50 px-3 py-2">
          <p className="break-words whitespace-pre-wrap text-ink">
            {goal.condition}
          </p>
          {checks.length === 0 ? (
            <p className="text-muted-ink">
              No checks yet. The first one runs when this turn ends.
            </p>
          ) : (
            <ol className="flex flex-col gap-1 text-muted-ink">
              {checks.map((check, i) => (
                <li key={i} className="flex gap-2">
                  <span className="shrink-0 text-muted-soft tabular-nums">
                    Turn {check.turns}
                  </span>
                  <span>{check.reason}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </ComposerTab>
  );
}
