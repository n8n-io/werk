import type {
  GitHubIssuePreview,
  GitHubIssueState,
  GitHubPullPreview,
  GitHubPullState,
} from '@n8n-loop/protocol/host-api/link-preview';
import {
  CircleCheckIcon,
  CircleDotIcon,
  CircleSlashIcon,
  GitMergeIcon,
  GitPullRequestClosedIcon,
  GitPullRequestDraftIcon,
  GitPullRequestIcon,
  type LucideIcon,
} from 'lucide-react';

import {cn} from '@/lib/utils';

import type {LinkPreviewPresenter} from './preview-link';

interface Look {
  icon: LucideIcon;
  colour: string;
  label: string;
}

const MERGED_PURPLE = 'text-[#8957e5]';

/** GitHub's own issue icons, colours and words, as people know them from github.com. */
const ISSUE: Record<GitHubIssueState, Look> = {
  open: {icon: CircleDotIcon, colour: 'text-success-ink', label: 'Open'},
  closed: {icon: CircleCheckIcon, colour: MERGED_PURPLE, label: 'Closed'},
  'not-planned': {
    icon: CircleSlashIcon,
    colour: 'text-muted-ink',
    label: 'Not planned',
  },
  duplicate: {
    icon: CircleSlashIcon,
    colour: 'text-muted-ink',
    label: 'Duplicate',
  },
};

/** GitHub's own pull request icons, colours and words. */
const PULL: Record<GitHubPullState, Look> = {
  draft: {
    icon: GitPullRequestDraftIcon,
    colour: 'text-muted-ink',
    label: 'Draft',
  },
  open: {icon: GitPullRequestIcon, colour: 'text-success-ink', label: 'Open'},
  merged: {icon: GitMergeIcon, colour: MERGED_PURPLE, label: 'Merged'},
  closed: {
    icon: GitPullRequestClosedIcon,
    colour: 'text-error-ink',
    label: 'Closed',
  },
};

/**
 * A GitHub issue or pull request's card: GitHub's state icon, then who has it and who opened it, and a pull request's
 * size.
 */
export const githubPresenter: LinkPreviewPresenter<
  GitHubIssuePreview | GitHubPullPreview
> = {
  app: 'GitHub',
  status: item => {
    const {
      icon: Icon,
      colour,
      label,
    } = item.kind === 'issue' ? ISSUE[item.state] : PULL[item.state];

    return {
      icon: <Icon size={13} className={cn('shrink-0', colour)} />,
      label,
    };
  },
  details: item => [
    item.assignees?.join(', ') ??
      (item.kind === 'issue' ? 'Unassigned' : undefined),
    item.author && `opened by ${item.author}`,
    item.kind === 'pull-request' && item.diff && (
      <span key="diff">
        <span className="text-diff-insert-ink">+{item.diff.additions}</span>{' '}
        <span className="text-diff-delete-ink">−{item.diff.deletions}</span>
      </span>
    ),
  ],
};
