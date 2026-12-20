import type {BranchPr} from '@n8n-werk/protocol/host-api/types';
import {
  CheckIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
} from 'lucide-react';
import type {ReactNode} from 'react';

import {Tooltip, TooltipTrigger} from '@/components/ui/tooltip';
import {TooltipLines} from '@/features/issues/linear';
import {cn} from '@/lib/utils';

import {prSignals, prTooltipLines} from './pr-signals';

const PR_ICON = {
  draft: {icon: GitPullRequestDraftIcon, tone: 'text-muted-soft'},
  open: {icon: GitPullRequestIcon, tone: 'text-success-ink'},
  merged: {icon: GitMergeIcon, tone: 'text-violet-500'},
  closed: {icon: GitPullRequestClosedIcon, tone: 'text-danger'},
} as const;

/** A pull request's state as its icon in its colour: draft grey, open green, merged purple, closed red. */
export function PrStateIcon({
  state,
  className,
}: {
  state: BranchPr['state'];
  className?: string;
}): ReactNode {
  const {icon: Icon, tone} = PR_ICON[state];

  return <Icon size={12} className={cn('shrink-0', tone, className)} />;
}

/**
 * A branch's pull request as one compact mark: its state's icon, a dot on it while CI fails or runs, a check once
 * approved, a speech bubble when changes are requested. The rest is in its tooltip; a click opens the PR (web links in
 * the app window open in the system browser).
 */
export function PrMark({
  pr,
  className,
}: {
  pr: BranchPr;
  className?: string;
}): ReactNode {
  const {dot, approved, changes} = prSignals(pr);
  const lines = prTooltipLines(pr);

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <a
            href={pr.url}
            target="_blank"
            rel="noreferrer"
            // The row folds or starts a drag on its own clicks; this one only opens the PR.
            onClick={e => e.stopPropagation()}
            onPointerDown={e => e.stopPropagation()}
            aria-label={`Open pull request: ${lines.slice(0, -1).join(', ')}`}
            className={cn(
              'flex h-5 shrink-0 cursor-pointer items-center gap-0.5 rounded-(--radius-xs) px-0.5 hover:bg-hairline-soft',
              className,
            )}
          />
        }
      >
        <span className="relative flex">
          <PrStateIcon state={pr.state} />
          {dot && (
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 size-[5px] rounded-full ring-[1.5px] ring-canvas',
                dot === 'failure' ? 'bg-danger' : 'bg-warning-ink',
              )}
            />
          )}
        </span>
        {approved && (
          <CheckIcon
            size={11}
            strokeWidth={2.5}
            className="shrink-0 text-success-ink"
          />
        )}
        {changes && (
          <MessageSquareIcon size={11} className="shrink-0 text-warning-ink" />
        )}
      </TooltipTrigger>
      <TooltipLines lines={lines} />
    </Tooltip>
  );
}
