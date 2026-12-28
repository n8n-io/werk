import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {
  AlarmClockIcon,
  ArchiveRestoreIcon,
  BellIcon,
  PauseIcon,
  PlayIcon,
  RepeatIcon,
  XIcon,
} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {routineBusyReason} from '@/features/bots/run-routine';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {
  nextRunLabel,
  scheduleWhenLabel,
  type Upcoming,
  upcomingRoutines,
  useClock,
  useThreadRoutines,
} from './use-thread-routines';

/** Matches the title bar's breadcrumb items, so the clock reads as part of the path. */
const ITEM =
  'inline-flex h-7 shrink-0 items-center gap-1 rounded-(--radius-sm) px-1.5 type-small font-medium text-muted-ink cursor-pointer outline-none transition-[background-color,color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover hover:text-ink focus-visible:bg-floor-hover focus-visible:text-ink data-popup-open:bg-floor-hover data-popup-open:text-ink [-webkit-app-region:no-drag] [&_svg]:shrink-0';

/**
 * A small clock after the thread's title while it has upcoming schedules (reminders or recurring asks the agent put on
 * it): the time until the next run, and how many when there are several. It opens a list of them, each to run now or
 * cancel. On an archived thread the host pauses them, so the chip reads "Paused" and the list offers to unarchive.
 */
export function ThreadSchedules({
  threadId,
  status,
  archived = false,
  onUnarchive,
}: {
  threadId: string;
  /** The thread's state, so Run now says why it can't while the thread is busy. */
  status?: ThreadSummary['status'];
  /** The thread is archived: its schedules are paused until it's unarchived. */
  archived?: boolean;
  /** Unarchives the thread, which resumes its schedules. */
  onUnarchive?: () => void;
}) {
  const routines = useThreadRoutines(threadId);
  const upcoming = upcomingRoutines(routines);

  const now = useClock();
  const next = upcoming[0];
  if (!next) return null;
  const busy = routineBusyReason(
    {name: 'This thread'},
    status ? {status} : undefined,
  );

  const when = nextRunLabel(next.at, now);
  const count = upcoming.length;
  const several = count === 1 ? when : `${when} · ${count}`;
  const label = archived ? 'Paused' : several;
  const summary = archived
    ? `${count} scheduled, paused while this thread is archived`
    : `${count} scheduled, next ${when}`;

  return (
    <Popover>
      <PopoverTrigger
        className={cn(ITEM, archived && 'text-muted-soft')}
        title={summary}
        aria-label={summary}
      >
        {archived ? <PauseIcon size={12} /> : <AlarmClockIcon size={13} />}
        <span className="tabular-nums">{label}</span>
      </PopoverTrigger>
      <PopoverContent
        aria-label="Thread schedules"
        align="start"
        sideOffset={6}
        className="max-h-[calc(var(--available-height)-0.5rem)] w-[22rem] gap-0 p-1.5"
      >
        <div className="flex items-baseline justify-between px-2 pt-1 pb-1">
          <span className="type-caption font-medium text-muted-ink">
            Scheduled on this thread
          </span>
          <span className="type-caption text-muted-soft tabular-nums">
            {count}
          </span>
        </div>
        {archived && (
          <div className="mx-0.5 mb-1 flex items-center gap-2 rounded-(--radius-control) bg-floor px-2.5 py-2">
            <PauseIcon size={12} className="shrink-0 text-muted-ink" />
            <span className="flex-1 type-caption text-muted-ink">
              Paused while this thread is archived. Nothing runs until you
              unarchive it.
            </span>
            {onUnarchive && (
              <button
                type="button"
                onClick={onUnarchive}
                className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-xs) border border-hairline px-2 type-caption font-medium text-ink transition-colors duration-(--duration-fast) hover:bg-floor-hover"
              >
                <ArchiveRestoreIcon size={11} />
                Unarchive
              </button>
            )}
          </div>
        )}
        <ul className="flex min-h-0 flex-col overflow-y-auto overscroll-contain">
          {upcoming.map(r => (
            <ScheduleRow
              key={r.id}
              routine={r}
              now={now}
              busy={busy}
              paused={archived}
            />
          ))}
        </ul>
        {!archived && (
          <div className="mt-1 border-t border-hairline/70 px-2 pt-1.5 pb-0.5 type-caption text-muted-soft">
            Runs here even when you're away. Add more in the Schedules panel.
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}

function ScheduleRow({
  routine,
  now,
  busy,
  paused,
}: {
  routine: Upcoming;
  /** The time the countdowns are read from, so they all move together. */
  now: number;
  /** Why it can't run now, or undefined when it can. */
  busy?: string;
  /** The thread is archived: the row is muted and can't run now, only be cancelled. */
  paused: boolean;
}) {
  const [working, setWorking] = useState(false);
  const Icon = routine.schedule.kind === 'once' ? BellIcon : RepeatIcon;

  const act = (call: () => Promise<void>) => {
    setWorking(true);
    void call()
      .catch((err: unknown) => notify(ipcErrorMessage(err), 'error'))
      .finally(() => setWorking(false));
  };

  return (
    <li className="group/row flex items-start gap-2.5 rounded-(--radius-control) px-2 py-2 hover:bg-floor-hover">
      <Icon
        size={13}
        aria-label={routine.schedule.kind === 'once' ? 'Reminder' : 'Routine'}
        className={cn(
          'mt-[3px] shrink-0 text-muted-soft',
          paused && 'opacity-60',
        )}
      />
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-col gap-0.5',
          paused && 'opacity-60',
        )}
      >
        <span
          className="line-clamp-2 type-small break-words text-ink"
          title={routine.prompt}
        >
          {routine.prompt}
        </span>
        <span className="type-caption break-words text-muted-soft">
          {scheduleWhenLabel(routine)}
        </span>
      </div>
      <div className="relative flex h-5 shrink-0 items-center">
        <span
          className={cn(
            'type-caption text-muted-ink tabular-nums',
            paused && 'text-muted-soft',
            'group-focus-within/row:invisible group-hover/row:invisible [@media(hover:none)]:visible!',
          )}
        >
          {paused ? 'Paused' : nextRunLabel(routine.at, now)}
        </span>
        <span className="absolute right-0 hidden items-center gap-0.5 group-focus-within/row:flex group-hover/row:flex [@media(hover:none)]:static [@media(hover:none)]:ml-2 [@media(hover:none)]:flex">
          {!paused && (
            <RowButton
              label={busy ?? 'Run now'}
              disabled={working || Boolean(busy)}
              onClick={() =>
                act(() => host.runThreadRoutine(routine.threadId, routine.id))
              }
            >
              <PlayIcon size={12} />
            </RowButton>
          )}
          <RowButton
            label="Cancel"
            disabled={working}
            onClick={() =>
              act(() => host.removeThreadRoutine(routine.threadId, routine.id))
            }
          >
            <XIcon size={12} />
          </RowButton>
        </span>
      </div>
    </li>
  );
}

function RowButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex size-6 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft transition-colors duration-(--duration-fast) hover:bg-surface-strong hover:text-ink disabled:pointer-events-none disabled:opacity-40"
    >
      {children}
    </button>
  );
}
