import type {BranchPr} from '@n8n-loop/protocol/host-api/types';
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

function prLayout(inline: boolean, changes: boolean, failed: boolean) {
  if (inline)
    return {
      root: 'inline-flex shrink-0 items-center text-[11px] leading-4 font-normal text-muted-ink',
      row: 'flex items-center gap-1.5',
      draft: '',
      icon: 'shrink-0',
      requested: '',
    };

  return {
    root: '@container mt-0.5 block text-[11px] leading-4 font-normal text-muted-ink',
    row: 'flex items-center gap-1 @[260px]:gap-2',
    draft: changes && failed ? 'hidden @[205px]:inline' : '',
    icon: 'hidden shrink-0 @[260px]:block',
    requested: failed
      ? 'sr-only @[260px]:not-sr-only @[260px]:whitespace-nowrap'
      : 'sr-only @[170px]:not-sr-only @[170px]:whitespace-nowrap',
  };
}

export function ThreadPr({
  pr,
  inline = false,
}: {
  pr?: BranchPr | null;
  inline?: boolean;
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
  const layout = prLayout(inline, changes, failed);
  const title = [
    `${draft ? 'Draft' : 'Open'} #${pr.number}`,
    pr.title,
    review,
    ci,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <span className={layout.root} title={title}>
      <span className={layout.row}>
        <span className="flex shrink-0 items-center gap-1">
          <Icon size={12} />
          {draft && <span className={layout.draft}>Draft</span>}#{pr.number}
        </span>
        {(changes || failed || label) && (
          <span className="text-muted-soft">·</span>
        )}
        {changes && (
          <span className="flex min-w-0 items-center gap-1 text-warning-ink">
            <MessageSquareWarning className={layout.icon} size={12} />
            <span className="truncate">
              Changes
              <span className={layout.requested}> requested</span>
            </span>
          </span>
        )}
        {failed && (
          <span className="flex shrink-0 items-center gap-1 text-danger">
            <CircleX className={layout.icon} size={12} />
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
