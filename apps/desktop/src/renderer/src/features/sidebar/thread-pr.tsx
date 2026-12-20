import type {BranchPr} from '@n8n-werk/protocol/host-api/types';
import {
  CircleX,
  GitPullRequest,
  GitPullRequestDraft,
  MessageSquareWarning,
} from 'lucide-react';

const reviews = {
  changes: 'Changes requested',
  approved: 'Approved',
  awaiting: 'Awaiting review',
};

const checks = {
  failure: 'CI failed',
  pending: 'Awaiting CI',
  success: 'CI passed',
};

/** An open or draft PR inline in a thread's meta line (the project overview): number, then review and CI as words. */
export function ThreadPr({
  pr,
}: {
  pr?: BranchPr | null;
}): React.JSX.Element | null {
  if (!pr || !['open', 'draft'].includes(pr.state)) return null;

  const draft = pr.state === 'draft';
  const Icon = draft ? GitPullRequestDraft : GitPullRequest;
  const changes = pr.review === 'changes';
  const failed = pr.checks === 'failure';
  const review =
    pr.review && !(draft && pr.review === 'awaiting') && reviews[pr.review];

  const ci = pr.checks && checks[pr.checks];
  const waiting = pr.checks === 'pending';
  const label = !draft && !changes && !failed && (waiting ? ci : review);
  const approved = !waiting && pr.review === 'approved';
  const title = [
    `${draft ? 'Draft' : 'Open'} #${pr.number}`,
    pr.title,
    review,
    ci,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <span
      className="inline-flex shrink-0 items-center text-[11px] leading-4 font-normal text-muted-ink"
      title={title}
    >
      <span className="flex items-center gap-1.5">
        <span className="flex shrink-0 items-center gap-1">
          <Icon size={12} />
          {draft && <span>Draft</span>}#{pr.number}
        </span>
        {(changes || failed || label) && (
          <span className="text-muted-soft">·</span>
        )}
        {changes && (
          <span className="flex min-w-0 items-center gap-1 text-warning-ink">
            <MessageSquareWarning className="shrink-0" size={12} />
            <span className="truncate">Changes requested</span>
          </span>
        )}
        {failed && (
          <span className="flex shrink-0 items-center gap-1 text-danger">
            <CircleX className="shrink-0" size={12} />
            {ci}
          </span>
        )}
        {label && (
          <span className={approved ? 'truncate text-success-ink' : 'truncate'}>
            {label}
          </span>
        )}
      </span>
    </span>
  );
}
