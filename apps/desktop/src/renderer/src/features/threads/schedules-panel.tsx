import {
  type Schedule,
  onceScheduleAt,
} from '@n8n-werk/protocol/host-api/schedule';
import {MAX_THREAD_ROUTINES} from '@n8n-werk/protocol/host-api/thread-routines';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {
  BellIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import {type ReactElement, type ReactNode, useState} from 'react';

import {PanelAction, PanelEmpty, PanelHeader} from '@/components/panel-header';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {routineBusyReason} from '@/features/bots/run-routine';
import {archiveThreads} from '@/lib/archive';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {isShortcut, shortcutHint} from '@/lib/shortcuts';
import {cn} from '@/lib/utils';

import {
  nextRunLabel,
  scheduleWhenLabel,
  type Upcoming,
  upcomingRoutines,
  useClock,
  useThreadRoutines,
} from './use-thread-routines';

type Kind = Schedule['kind'];

const KINDS: {value: Kind; label: string}[] = [
  {value: 'once', label: 'Once'},
  {value: 'hourly', label: 'Every hour'},
  {value: 'daily', label: 'Every day'},
  {value: 'weekdays', label: 'Every weekday'},
  {value: 'weekly', label: 'Every week'},
];

const DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

const MINUTES = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55];

const FIVE_MIN = 5 * 60_000;

/** A time some minutes from now, rounded up to the next five minutes. */
function inMinutes(minutes: number, now = Date.now()) {
  return onceScheduleAt(
    Math.ceil((now + minutes * 60_000) / FIVE_MIN) * FIVE_MIN,
  );
}

/** Tomorrow at 9 AM. */
function tomorrowNine(now = Date.now()) {
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);

  return onceScheduleAt(d.getTime());
}

/** When a one-off draft fires, on the local clock. */
function onceAt({date, time}: {date: string; time: string}) {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, m] = time.split(':').map(Number);

  return new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1, h ?? 0, m ?? 0).getTime();
}

interface Draft {
  prompt: string;
  kind: Kind;
  date: string;
  time: string;
  minute: number;
  day: number;
}

function newDraft(): Draft {
  const at = inMinutes(30);

  return {
    prompt: '',
    kind: 'once',
    date: at.date,
    time: at.time,
    minute: 0,
    day: new Date().getDay(),
  };
}

function draftSchedule(d: Draft): Schedule {
  switch (d.kind) {
    case 'once':
      return {kind: 'once', date: d.date, time: d.time};
    case 'hourly':
      return {kind: 'hourly', minute: d.minute};
    case 'weekly':
      return {kind: 'weekly', day: d.day, time: d.time};
    default:
      return {kind: d.kind, time: d.time};
  }
}

/** The Scripts tab's field look, so the form reads as part of the same panel. */
const FIELD =
  'h-7 rounded-(--radius-xs) border border-hairline-soft bg-canvas/60 px-2 text-[12px] text-ink focus:border-hairline focus:outline-none';

/**
 * The right panel's Schedules tab: the open thread's reminders and recurring asks, each to run now or cancel, and a
 * form to add one. Laid out like the Scripts tab. On an archived thread they're paused and nothing can be added until
 * it's unarchived.
 */
export function SchedulesPanel({
  threadId,
  status,
  archived,
}: {
  threadId: string;
  /** The thread's state, so Run now says why it can't while the thread is busy. */
  status?: ThreadSummary['status'];
  archived: boolean;
}): ReactElement {
  const routines = useThreadRoutines(threadId);
  const upcoming = upcomingRoutines(routines);
  const now = useClock();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = routineBusyReason(
    {name: 'This thread'},
    status ? {status} : undefined,
  );

  const full = routines.length >= MAX_THREAD_ROUTINES;
  const open = Boolean(draft) && !archived;
  let addLabel = open ? 'Close form' : 'Add a schedule';
  if (archived) addLabel = 'Unarchive this thread to add a schedule';
  else if (full && !open)
    addLabel = `A thread can have at most ${MAX_THREAD_ROUTINES} schedules`;

  const change = (next: Partial<Draft>) => {
    setDraft(d => (d ? {...d, ...next} : d));
    setError(null);
  };

  const close = () => {
    setDraft(null);
    setError(null);
  };

  const toggle = () => {
    if (open) close();
    else {
      setDraft(newDraft());
      setError(null);
    }
  };

  const save = () => {
    if (!draft || !draft.prompt.trim()) return;

    // Caught here so the form says it in the user's words; the host's refusal is worded for the agent.
    if (draft.kind === 'once' && onceAt(draft) <= Date.now()) {
      setError('That time has already passed. Pick a later one.');

      return;
    }

    setSaving(true);
    void host
      .saveThreadRoutine(threadId, {
        prompt: draft.prompt.trim(),
        schedule: draftSchedule(draft),
      })
      .then(close)
      .catch((err: unknown) => setError(ipcErrorMessage(err)))
      .finally(() => setSaving(false));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelHeader
        title="Schedules"
        count={upcoming.length}
        actions={
          <Tooltip>
            <TooltipTrigger
              render={
                <PanelAction
                  onClick={toggle}
                  disabled={archived || (full && !open)}
                  aria-label={addLabel}
                />
              }
            >
              {open ? <XIcon size={13} /> : <PlusIcon size={13} />}
            </TooltipTrigger>
            <TooltipContent side="left">{addLabel}</TooltipContent>
          </Tooltip>
        }
      />

      {archived && (
        <div className="flex shrink-0 items-center gap-2 border-b border-hairline-soft bg-floor/60 px-3.5 py-2">
          <PauseIcon size={11} className="shrink-0 text-muted-soft" />
          <span className="min-w-0 flex-1 text-[11px] text-muted-ink">
            Paused while this thread is archived
          </span>
          <button
            type="button"
            onClick={() => void archiveThreads([threadId], false)}
            className="shrink-0 cursor-pointer rounded-(--radius-xs) px-1.5 py-0.5 text-[11px] font-medium text-ink hover:bg-floor-hover"
          >
            Unarchive
          </button>
        </div>
      )}

      {open && draft && (
        <ScheduleForm
          draft={draft}
          saving={saving}
          error={error}
          onChange={change}
          onSave={save}
          onCancel={close}
        />
      )}

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {upcoming.length === 0 ? (
          !open && (
            <PanelEmpty
              title="No schedules yet"
              action={
                archived ? undefined : {label: 'Add schedule', onClick: toggle}
              }
            >
              Set a reminder or a recurring message. It runs in this thread even
              when you're away.
            </PanelEmpty>
          )
        ) : (
          <ul className="space-y-0.5">
            {upcoming.map(r => (
              <PanelRow
                key={r.id}
                routine={r}
                now={now}
                busy={busy}
                paused={archived}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

/** One schedule, as a Scripts-style row: icon, the message on one line, when it repeats, and the next run. */
function PanelRow({
  routine,
  now,
  busy,
  paused,
}: {
  routine: Upcoming;
  now: number;
  busy?: string;
  paused: boolean;
}) {
  const [working, setWorking] = useState(false);
  const once = routine.schedule.kind === 'once';
  const Icon = once ? BellIcon : RepeatIcon;
  const when = scheduleWhenLabel(routine);
  // A routine's schedule already says when it runs next. A reminder says its day and time, led by the countdown
  // while that's in minutes: past an hour the countdown is the same day and time again.
  let subtitle = when;

  if (once && !paused) {
    const at = when.replace(/^Once, /, '');
    const soon = nextRunLabel(routine.at, now);
    subtitle = /^(in |now$)/.test(soon)
      ? `${soon} · ${at}`
      : at.charAt(0).toUpperCase() + at.slice(1);
  }

  if (paused) subtitle = `Paused · ${when}`;

  const act = (call: () => Promise<void>) => {
    setWorking(true);
    void call()
      .catch((err: unknown) => notify(ipcErrorMessage(err), 'error'))
      .finally(() => setWorking(false));
  };

  return (
    <li
      className="group flex items-center gap-2 rounded-(--radius-sm) px-2 py-2 transition-colors hover:bg-floor-hover"
      title={routine.prompt}
    >
      <span className="flex size-6 shrink-0 items-center justify-center text-muted-soft">
        <Icon size={12} aria-label={once ? 'Reminder' : 'Routine'} />
      </span>
      <div className={cn('min-w-0 flex-1', paused && 'opacity-45')}>
        <div className="truncate text-[12.5px] font-medium text-ink">
          {routine.prompt}
        </div>
        <div className="truncate text-[11px] text-muted-soft">{subtitle}</div>
      </div>
      <div className="hidden shrink-0 items-center gap-0.5 group-focus-within:flex group-hover:flex [@media(hover:none)]:flex">
        {!paused && (
          <RowButton
            label={busy ?? 'Run now'}
            disabled={working || Boolean(busy)}
            onClick={() =>
              act(() => host.runThreadRoutine(routine.threadId, routine.id))
            }
          >
            <PlayIcon size={11} />
          </RowButton>
        )}
        <RowButton
          label="Cancel schedule"
          danger
          disabled={working}
          onClick={() =>
            act(() => host.removeThreadRoutine(routine.threadId, routine.id))
          }
        >
          <Trash2Icon size={11} />
        </RowButton>
      </div>
    </li>
  );
}

function RowButton({
  label,
  danger,
  disabled,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
            className={cn(
              'flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover disabled:pointer-events-none disabled:opacity-40',
              danger ? 'hover:text-destructive' : 'hover:text-ink',
            )}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  );
}

function SmallSelect({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: string;
  options: {value: string; label: string}[];
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={v => {
        if (v !== null) onChange(String(v));
      }}
    >
      <SelectTrigger
        size="sm"
        aria-label={label}
        className={cn(
          'h-7 border-hairline-soft bg-canvas/60 text-[12px] text-ink',
          className,
        )}
      >
        <SelectValue>
          {options.find(o => o.value === value)?.label ?? ''}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {options.map(o => (
          <SelectItem key={o.value} value={o.value} className="text-[12px]">
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A pill under the message, Linear-style: an icon and the current value, opening a menu. */
const PILL =
  'flex h-7 cursor-pointer items-center gap-1.5 rounded-(--radius-xs) px-2 text-[11.5px] text-muted-ink ring-1 ring-hairline-soft hover:bg-floor-hover hover:text-ink data-[popup-open]:bg-floor-hover data-[popup-open]:text-ink';

function Pill({
  icon,
  label,
  ariaLabel,
  children,
}: {
  icon: ReactNode;
  label: string;
  ariaLabel: string;
  children: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <button
            type="button"
            aria-label={`${ariaLabel}: ${label}`}
            className={cn(PILL, 'min-w-0')}
          />
        }
      >
        <span className="shrink-0">{icon}</span>
        <span className="truncate">{label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-48">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A clock time like 9 AM or 11:25 PM, in the user's locale. */
function clockLabel(time: string) {
  const [h, m] = time.split(':').map(Number);

  return new Date(2000, 0, 1, h ?? 0, m ?? 0).toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: m ? '2-digit' : undefined,
  });
}

/** Today, Tomorrow, or a short date for a one-off draft. */
function dayLabel(date: string) {
  const [y, mo, d] = date.split('-').map(Number);
  const at = new Date(y ?? 0, (mo ?? 1) - 1, d ?? 1);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((at.getTime() - today.getTime()) / 86_400_000);

  if (days === 0) return 'Today';

  if (days === 1) return 'Tomorrow';

  return at.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
}

/** What the When pill says for the draft. */
function whenPillLabel(d: Draft) {
  if (d.kind === 'once') return `${dayLabel(d.date)} ${clockLabel(d.time)}`;

  if (d.kind === 'hourly')
    return `:${String(d.minute).padStart(2, '0')} past the hour`;

  return clockLabel(d.time);
}

const REPEAT_LABEL: Record<Kind, string> = {
  once: 'Once',
  hourly: 'Hourly',
  daily: 'Daily',
  weekdays: 'Weekdays',
  weekly: 'Weekly',
};

/** Next Monday at 9 AM, a week out when it's Monday already. */
function nextMondayNine(now = Date.now()) {
  const d = new Date(now);
  d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7));
  d.setHours(9, 0, 0, 0);

  return onceScheduleAt(d.getTime());
}

function ScheduleForm({
  draft,
  saving,
  error,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  saving: boolean;
  error: string | null;
  onChange: (next: Partial<Draft>) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  // A one-off shows its date and time fields only once the user asks to pick them; the presets cover the rest.
  const [custom, setCustom] = useState(false);

  const pick = (at: {date: string; time: string}) => {
    onChange({kind: 'once', date: at.date, time: at.time});
    setCustom(false);
  };

  const time = (
    <input
      type="time"
      aria-label="Time"
      value={draft.time}
      onChange={e => e.target.value && onChange({time: e.target.value})}
      className={cn(FIELD, 'w-[92px]')}
    />
  );

  return (
    <form
      className="shrink-0 space-y-2 border-b border-hairline-soft bg-surface/50 px-3.5 py-3"
      onSubmit={e => {
        e.preventDefault();
        onSave();
      }}
    >
      <textarea
        dir="auto"
        autoFocus
        rows={2}
        aria-label="Schedule message"
        placeholder="What to post here, e.g. check if the deploy finished"
        value={draft.prompt}
        onChange={e => onChange({prompt: e.target.value})}
        onKeyDown={e => {
          if (e.key === 'Escape') onCancel();

          if (isShortcut('submit-field', e)) {
            e.preventDefault();
            onSave();
          }
        }}
        className="block w-full resize-none bg-transparent text-[12.5px] text-ink placeholder:text-muted-soft/70 focus:outline-none"
      />
      {/* A one-off says when in its own pill; a repeating one puts its fields beside the Repeat pill instead. */}
      <div className="flex items-center gap-1">
        {draft.kind === 'once' && (
          <Pill
            icon={<BellIcon size={11} />}
            label={whenPillLabel(draft)}
            ariaLabel="When"
          >
            {(
              [
                ['In 30 minutes', () => inMinutes(30)],
                ['In 1 hour', () => inMinutes(60)],
                ['In 3 hours', () => inMinutes(180)],
                ['Tomorrow, 9 AM', () => tomorrowNine()],
                ['Next Monday, 9 AM', () => nextMondayNine()],
              ] as const
            ).map(([label, at]) => (
              <DropdownMenuItem key={label} onClick={() => pick(at())}>
                {label}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => setCustom(true)}>
              Pick a date and time…
            </DropdownMenuItem>
          </Pill>
        )}
        <span className="shrink-0">
          <Pill
            icon={<RepeatIcon size={11} />}
            label={REPEAT_LABEL[draft.kind]}
            ariaLabel="Repeat"
          >
            {KINDS.map(k => (
              <DropdownMenuItem
                key={k.value}
                onClick={() => onChange({kind: k.value})}
              >
                {k.value === 'once' ? "Don't repeat" : k.label}
              </DropdownMenuItem>
            ))}
          </Pill>
        </span>
        {(draft.kind === 'daily' || draft.kind === 'weekdays') && time}
        {draft.kind === 'hourly' && (
          <SmallSelect
            label="Minute"
            value={String(draft.minute)}
            options={MINUTES.map(m => ({
              value: String(m),
              label: `At :${String(m).padStart(2, '0')}`,
            }))}
            onChange={v => onChange({minute: Number(v)})}
            className="min-w-0 flex-1"
          />
        )}
      </div>
      {draft.kind === 'weekly' && (
        <div className="grid grid-cols-[1fr_auto] gap-1.5">
          <SmallSelect
            label="Day"
            value={String(draft.day)}
            options={DAYS.map((name, i) => ({value: String(i), label: name}))}
            onChange={v => onChange({day: Number(v)})}
            className="w-full"
          />
          {time}
        </div>
      )}
      {draft.kind === 'once' && custom && (
        <div className="grid grid-cols-[1fr_auto] gap-1.5">
          <input
            type="date"
            aria-label="Date"
            value={draft.date}
            onChange={e => e.target.value && onChange({date: e.target.value})}
            className={cn(FIELD, 'min-w-0')}
          />
          {time}
        </div>
      )}
      {error && (
        <p role="alert" className="text-[11px] text-destructive">
          {error}
        </p>
      )}
      <div className="flex items-center gap-1.5 pt-0.5">
        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-soft">
          {shortcutHint('submit-field', '↵')} to add
        </span>
        <button
          type="button"
          onClick={onCancel}
          className="cursor-pointer rounded-(--radius-xs) px-2 py-1 text-[11px] text-muted-soft hover:bg-floor-hover hover:text-ink"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || !draft.prompt.trim()}
          className="cursor-pointer rounded-(--radius-xs) bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Add schedule
        </button>
      </div>
    </form>
  );
}
