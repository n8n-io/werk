import type {GitJob, ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {
  ArrowDownToLineIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitMergeIcon,
  LoaderIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react';
import {useState} from 'react';

import {
  ComposerTab,
  TAB_ICON_ACTION_DANGER,
  TAB_ICON_ACTION_LAST,
  TabIconAction,
} from '@/components/composer-tab';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {cn} from '@/lib/utils';

export type GitJobAction = 'run' | 'remove';

const JobIcon = ({job}: {job: GitJob}) =>
  job.running ? (
    <LoaderIcon size={12} className="shrink-0 animate-spin" />
  ) : job.kind === 'pull' ? (
    <ArrowDownToLineIcon size={12} className="shrink-0" />
  ) : job.kind === 'merge' ? (
    <GitMergeIcon size={12} className="shrink-0" />
  ) : (
    <RefreshCwIcon size={12} className="shrink-0" />
  );

/**
 * Git changes waiting to run in the open thread's place, above its composer like queued messages. Every thread of the
 * place shows them, as they all share its files: a job waits for each working thread there to finish its turn. Only a
 * thread that is itself working can run it now, since that stops the other turns too.
 */
export function GitQueueBar({
  jobs,
  threads,
  threadId,
  onAction,
}: {
  /** The place's jobs, in the order they run. */
  jobs: GitJob[];
  /** The place's threads. */
  threads: ThreadSummary[];
  threadId: string | null;
  onAction: (id: string, action: GitJobAction) => void;
}) {
  const [open, setOpen] = useState(false);
  const first = jobs[0];
  if (!first) return null;

  const running = jobs.some(j => j.running);
  const busy = threads.filter(t => t.status !== 'idle');
  const meBusy = busy.some(t => t.id === threadId);
  const others = busy.length - (meBusy ? 1 : 0);
  const many = jobs.length > 1;

  const when = running
    ? 'running now'
    : busy.length === 0
      ? 'starting now'
      : meBusy
        ? others === 0
          ? 'waiting for this thread to finish'
          : `waiting for this and ${others} other ${others === 1 ? 'thread' : 'threads'} to finish`
        : busy.length === 1
          ? `waiting for thread "${busy[0]!.title}" to finish`
          : `waiting for ${busy.length} threads to finish`;

  const waitingFor =
    busy.length > 0 && !running ? (
      <Tooltip>
        <TooltipTrigger
          render={
            <span className="cursor-default underline decoration-dotted underline-offset-2" />
          }
        >
          {when}
        </TooltipTrigger>
        <TooltipContent className="max-w-72 flex-col items-start gap-1 py-2">
          <span className="font-medium">
            Waiting for{' '}
            {busy.length === 1
              ? '1 active thread'
              : `${busy.length} active threads`}
          </span>
          <span className="text-muted-ink">
            Git operations wait for active threads on {first.place} to finish so
            files don&apos;t change mid-turn.
          </span>
          {busy.map(t => (
            <span key={t.id}>
              {t.title}
              {t.id === threadId && (
                <span className="text-muted-soft"> · this thread</span>
              )}
            </span>
          ))}
        </TooltipContent>
      </Tooltip>
    ) : (
      when
    );

  const waiting = jobs.filter(j => !j.running);

  return (
    <ComposerTab>
      <div className="flex items-center gap-1.5 py-1 pr-2 pl-4">
        {many ? (
          <button
            type="button"
            aria-label={open ? 'Hide the list' : 'Show the list'}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className="-ml-1 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-ink hover:bg-floor-hover hover:text-ink"
          >
            {open ? (
              <ChevronDownIcon size={12} />
            ) : (
              <ChevronRightIcon size={12} />
            )}
          </button>
        ) : (
          <span className="text-muted-ink">
            <JobIcon job={first} />
          </span>
        )}
        <span className="min-w-0 flex-1 truncate py-1">
          {!running && <span className="text-muted-ink">Queued: </span>}
          {many ? `${jobs.length} git operations` : first.label} on{' '}
          <span className="font-medium">{first.place}</span>
          <span className="text-muted-ink"> · {waitingFor}</span>
        </span>
        {waiting.length > 0 && (
          <TabIconAction
            label={
              waiting.length > 1
                ? `Cancel all ${waiting.length} queued git operations`
                : 'Cancel queued git operation'
            }
            className={!(meBusy && !running) ? TAB_ICON_ACTION_LAST : undefined}
            onClick={() => waiting.forEach(j => onAction(j.id, 'remove'))}
          >
            <XIcon size={13} />
          </TabIconAction>
        )}
        {meBusy && !running && (
          <TabIconAction
            label={
              others === 0
                ? 'Stop this turn and run now'
                : `Stop ${busy.length} threads and run now`
            }
            className={cn(
              'text-ink',
              TAB_ICON_ACTION_DANGER,
              TAB_ICON_ACTION_LAST,
            )}
            onClick={() => onAction(first.id, 'run')}
          >
            <ArrowUpIcon size={13} />
            {busy.length > 1 && (
              <span className="font-mono text-[11px] tabular-nums">
                {busy.length}
              </span>
            )}
          </TabIconAction>
        )}
      </div>
      {many &&
        open &&
        jobs.map((j, i) => (
          <div key={j.id} className="flex items-center gap-1.5 py-1 pr-2 pl-9">
            <span className="w-3 shrink-0 text-muted-soft tabular-nums">
              {i + 1}
            </span>
            <span className="text-muted-ink">
              <JobIcon job={j} />
            </span>
            <span className="min-w-0 flex-1 truncate py-1">{j.label}</span>
            {!j.running && (
              <TabIconAction
                label="Cancel queued git operation"
                className={TAB_ICON_ACTION_LAST}
                onClick={() => onAction(j.id, 'remove')}
              >
                <XIcon size={13} />
              </TabIconAction>
            )}
          </div>
        ))}
    </ComposerTab>
  );
}
