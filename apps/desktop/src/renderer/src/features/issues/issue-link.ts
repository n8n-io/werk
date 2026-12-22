import type {
  LinearIssue,
  LinearStatus,
  ThreadSummary,
} from '@n8n-werk/protocol/host-api/types';

/** The issue a worktree shows: its oldest thread's that has one, or null when none of them is linked. */
export function worktreeIssueId(
  threads: readonly Pick<ThreadSummary, 'createdAt' | 'issue'>[],
): string | null {
  let oldest: {at: number; id: string} | null = null;

  for (const t of threads) {
    const id = t.issue?.id;
    if (id && (!oldest || t.createdAt < oldest.at))
      oldest = {at: t.createdAt, id};
  }

  return oldest?.id ?? null;
}

/** The issue IDs threads link to, sorted and joined: what says a project's links changed. */
export const linkedIssueIds = (
  threads: readonly Pick<ThreadSummary, 'issue'>[],
): string =>
  [...new Set(threads.flatMap(t => (t.issue?.id ? [t.issue.id] : [])))]
    .sort()
    .join(',');

export type StatusKind =
  | 'backlog'
  | 'unstarted'
  | 'progress'
  | 'review'
  | 'blocked'
  | 'done'
  | 'canceled';

/**
 * How Linear draws a status: by its type, with the started ones told apart by name (Review a fuller pie than In
 * Progress), and Blocked by its name whatever its type.
 */
export function statusKind({name, type}: LinearStatus): StatusKind {
  if (/blocked/i.test(name)) return 'blocked';
  if (type === 'completed') return 'done';
  if (type === 'canceled') return 'canceled';
  if (type === 'unstarted') return 'unstarted';
  if (type === 'started') return /review/i.test(name) ? 'review' : 'progress';

  return 'backlog';
}

/** The chip's tooltip, one fact per line: ID, title, status, assignee, and where a click goes. */
export function issueTooltipLines(issue: LinearIssue): string[] {
  return [
    issue.id,
    issue.title,
    issue.status.name,
    issue.assignee ? `Assigned to ${issue.assignee}` : 'Unassigned',
    'Click to open in Linear',
  ];
}
