import type {
  LinearIssue,
  LinearStatus,
} from '@n8n-werk/protocol/host-api/types';
import type {ReactNode} from 'react';

import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {cn} from '@/lib/utils';

import {issueTooltipLines, type StatusKind, statusKind} from './issue-link';

/** Theme-aware semantic status colours so icons stay legible in both Dark and Light themes. */
const COLOR: Record<StatusKind, string> = {
  backlog: 'var(--color-muted-soft)',
  unstarted: 'var(--color-muted-soft)',
  progress: 'var(--color-warning-ink)',
  review: 'var(--color-success-ink)',
  blocked: 'var(--color-danger)',
  done: 'var(--color-unread)',
  canceled: 'var(--color-muted-soft)',
};

/**
 * Linear's status circle: dashed for backlog, empty for unstarted, a pie for started ones (half for In Progress,
 * three quarters for Review), red with a dash for Blocked, a filled check once completed, a grey cross if canceled.
 */
export function StatusIcon({
  status,
  size = 12,
  className,
}: {
  status: LinearStatus;
  size?: number;
  className?: string;
}): ReactNode {
  const kind = statusKind(status);
  const color = COLOR[kind];
  const pie = (fraction: number) => (
    <circle
      cx="7"
      cy="7"
      r="2"
      fill="none"
      stroke={color}
      strokeWidth="4"
      strokeDasharray={`${fraction * 2 * Math.PI * 2} 100`}
      transform="rotate(-90 7 7)"
    />
  );

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 14 14"
      aria-label={status.name}
      role="img"
      className={cn('shrink-0', className)}
    >
      {kind === 'done' || kind === 'canceled' ? (
        <>
          <circle cx="7" cy="7" r="6.5" fill={color} />
          <path
            d={kind === 'done' ? 'M4.3 7.2 6.1 9l3.6-3.8' : 'M5 5l4 4M9 5 5 9'}
            fill="none"
            stroke="white"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      ) : (
        <>
          <circle
            cx="7"
            cy="7"
            r="6"
            fill="none"
            stroke={color}
            strokeWidth="1.5"
            strokeDasharray={kind === 'backlog' ? '1.4 1.74' : undefined}
          />
          {kind === 'progress' && pie(0.5)}
          {kind === 'review' && pie(0.75)}
          {kind === 'blocked' && (
            <path
              d="M4.4 7h5.2"
              stroke={color}
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          )}
        </>
      )}
    </svg>
  );
}

/**
 * An issue's ID as a quiet mono link to Linear (opened in the default browser), its status icon first, with the issue
 * in its tooltip. Until the issue is read (or while Linear isn't connected) it's the bare ID, without icon or link.
 */
export function IssueChip({
  id,
  issue,
  showStatus = true,
  className,
}: {
  id: string;
  issue?: LinearIssue;
  /** Leads with the status icon; off where the row's own icon already shows it, like an issue's heading. */
  showStatus?: boolean;
  className?: string;
}): ReactNode {
  const base =
    'flex shrink-0 items-center gap-1 rounded-(--radius-xs) font-mono text-[10.5px] font-normal tracking-normal text-muted-soft';

  if (!issue)
    return (
      <span className={cn(base, className)} title={`Linear issue ${id}`}>
        {id}
      </span>
    );

  const lines = issueTooltipLines(issue);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          // Web links in the app window open in the system browser (see the main window's open handler).
          <a
            href={issue.url}
            target="_blank"
            rel="noreferrer"
            onClick={e => e.stopPropagation()}
            aria-label={`Open ${id} in Linear`}
            className={cn(
              base,
              'cursor-pointer hover:text-ink hover:underline',
              className,
            )}
          />
        }
      >
        {showStatus && <StatusIcon status={issue.status} size={11} />}
        {id}
      </TooltipTrigger>
      <TooltipLines lines={lines} />
    </Tooltip>
  );
}

/** A sidebar mark's tooltip: the first line as its heading, one fact per line after it, the last (where a click goes) muted. */
export function TooltipLines({lines}: {lines: string[]}): ReactNode {
  const last = lines.length - 1;

  return (
    <TooltipContent
      side="right"
      className="max-w-72 flex-col items-start gap-0.5 py-2"
    >
      {lines.map((line, i) => (
        <span
          key={i}
          className={cn(
            i === 0 ? 'font-medium' : 'font-normal',
            i > 0 && i === last && 'opacity-70',
          )}
        >
          {line}
        </span>
      ))}
    </TooltipContent>
  );
}
