import type {ReviewAsk} from '@n8n-werk/protocol/host-api/review';
import type {ChangeStage} from '@n8n-werk/protocol/host-api/types';

import {formatReviewMessage} from '../../lib/review-message';

/** A comment on lines of a file, waiting to be sent to the agent with the rest of the review. */
export interface ReviewComment {
  id: string;
  path: string;
  /** Reopen the comparison this comment came from, even after its tab closes. */
  stage?: ChangeStage;
  base?: string;
  /** "new" for lines of the file as it is now, "old" for lines the change removed. */
  side: 'new' | 'old';
  /** 1-based lines on that side. */
  startLine: number;
  endLine: number;
  /** The line of the file as it is now that the comment shows under. */
  anchor: number;
  /** The commented lines, so the agent sees what was meant even after the file moves on. */
  code: string;
  text: string;
  /** When it was made, for its place among the thread's quotes in the tray; comments saved before have none. */
  at?: number;
}

export function lineLabel(c: {
  side: 'new' | 'old';
  startLine: number;
  endLine: number;
}): string {
  const lines =
    c.startLine === c.endLine
      ? `line ${c.startLine}`
      : `lines ${c.startLine}–${c.endLine}`;

  return c.side === 'old'
    ? `Removed ${lines}`
    : lines[0]!.toUpperCase() + lines.slice(1);
}

export function formatReview(
  comments: ReviewComment[],
  summary: string,
): string {
  return formatReviewMessage({
    summary,
    comments: comments.map(c => ({
      path: c.path,
      lines: lineLabel(c).toLowerCase(),
      startLine: c.startLine,
      code: c.code,
      text: c.text,
    })),
  });
}

/** A question's whole thread as a review comment's text, for the agent to act on. */
export function askAsComment(ask: ReviewAsk): string {
  const turns = [ask, ...(ask.replies ?? [])];
  const log = turns
    .map(t => `Q: ${t.question}\nA: ${t.answer ?? '(no answer)'}`)
    .join('\n\n');

  return `${turns.at(-1)!.question}\n\n(What I asked while reviewing, and the answers I got:\n${log})`;
}
