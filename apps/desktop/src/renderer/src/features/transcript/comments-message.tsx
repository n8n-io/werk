import {ChevronRightIcon, MessageSquareQuoteIcon} from 'lucide-react';

import {CodeBlock, CodePre} from '@/components/code-block';
import {languageFor} from '@/components/code-languages';
import {Inline} from '@/features/changes/ask-card';
import {CommentPin, QUOTE_TAG} from '@/features/comments/comment-pin';
import {
  type CommentsMessage,
  type CommentsQuote,
  quoteLabel,
} from '@/lib/comments-message';
import type {ReviewMessageComment} from '@/lib/review-message';
import {cn} from '@/lib/utils';

/**
 * A sent batch of the thread's comments: the optional note, a single hairline-divided list of numbered quotes and diff
 * comments matching the composer tray, and the raw text sent to the agent behind a toggle.
 */
export function CommentsMessageCard({
  message,
  text,
  replyLabel,
}: {
  message: CommentsMessage;
  /** The message as sent. */
  text: string;
  /** Whose replies "On your reply" quotes, e.g. a bot's name in its conversation. */
  replyLabel?: string;
}) {
  const n = message.items.length;

  return (
    <div className="w-full overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-4 pt-3 pb-2 type-small font-medium text-ink">
        <MessageSquareQuoteIcon size={14} className="text-muted-ink" />
        Comments
        <span className="type-caption font-normal text-muted-ink">· {n}</span>
      </div>
      {message.note && (
        <p
          dir="auto"
          className="px-4 pb-2.5 type-body whitespace-pre-wrap wrap-break-word text-ink [unicode-bidi:plaintext]"
        >
          {message.note}
        </p>
      )}
      <ul className="mx-2 mb-2 divide-y divide-hairline-soft overflow-hidden rounded-[12px] border border-hairline-soft bg-surface">
        {message.items.map((item, i) =>
          // A sent batch never changes
          item.kind === 'diff' ? (
            <DiffCommentRow key={i} index={i + 1} comment={item} />
          ) : (
            <QuoteRow
              key={i}
              index={i + 1}
              item={item}
              replyLabel={replyLabel}
            />
          ),
        )}
      </ul>
      <details className="group/sees px-4 pt-0.5 pb-3">
        <summary className="flex w-fit cursor-pointer list-none items-center gap-1 type-caption text-muted-soft transition-colors hover:text-ink [&::-webkit-details-marker]:hidden">
          <ChevronRightIcon
            size={12}
            className="transition-[rotate] group-open/sees:rotate-90"
          />
          What the agent sees
        </summary>
        <CodePre className="mt-2 max-h-[280px] text-[12px]">{text}</CodePre>
      </details>
    </div>
  );
}

function QuoteRow({
  index,
  item,
  replyLabel,
}: {
  index: number;
  item: CommentsQuote;
  replyLabel?: string;
}) {
  const {label, path, startLine} = quoteLabel(item.heading, replyLabel);
  // Hide the redundant "Agent's reply" source label; keep specific sources (files, tools, cards, bots).
  const showLabel = item.heading !== 'On your reply' || Boolean(replyLabel);

  const excerpt = item.code
    ? {text: item.code.text, mono: true}
    : item.quote
      ? {text: item.quote, mono: false}
      : null;

  return (
    <li className="flex items-start gap-2.5 px-3 py-2.5">
      <div className="mt-[1px]">
        <CommentPin n={index} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1.5">
        {item.comment && (
          <p
            dir="auto"
            className="w-full type-small leading-snug whitespace-pre-wrap wrap-break-word text-ink [unicode-bidi:plaintext]"
          >
            {item.comment}
          </p>
        )}
        {item.code && path ? (
          <div className="w-full space-y-1">
            {showLabel && (
              <span className="block truncate type-caption text-muted-soft">
                <Inline text={label} />
              </span>
            )}
            <CodeBlock
              code={item.code.text}
              language={languageFor(item.code.lang ?? path)}
              startingLineNumber={startLine}
              wrap
              className="max-h-[160px] py-2 text-[12px]"
            />
          </div>
        ) : (
          <div className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
            {showLabel && (
              <span className="max-w-full truncate type-caption text-muted-soft">
                <Inline text={label} />
              </span>
            )}
            {excerpt && (
              <span
                className={cn(
                  QUOTE_TAG,
                  excerpt.mono ? 'font-mono text-[11.5px]' : 'type-caption',
                )}
              >
                {excerpt.mono ? excerpt.text : `“${excerpt.text}”`}
              </span>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

function DiffCommentRow({
  index,
  comment: c,
}: {
  index: number;
  comment: ReviewMessageComment;
}) {
  const slash = c.path.lastIndexOf('/');

  return (
    <li className="flex items-start gap-2.5 px-3 py-2.5">
      <div className="mt-[1px]">
        <CommentPin n={index} />
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <p className="type-small leading-snug whitespace-pre-wrap wrap-break-word text-ink">
          {c.text}
        </p>
        <div className="flex min-w-0 items-baseline gap-2">
          <span
            className="min-w-0 truncate font-mono text-[11.5px]"
            title={c.path}
          >
            <span className="text-muted-ink">{c.path.slice(0, slash + 1)}</span>
            <span className="font-medium text-ink">
              {c.path.slice(slash + 1)}
            </span>
          </span>
          <span className="ml-auto shrink-0 type-caption text-muted-soft">
            {c.lines}
          </span>
        </div>
        <CodeBlock
          code={c.code}
          language={languageFor(c.path)}
          startingLineNumber={c.startLine}
          wrap
          className="max-h-[160px] py-2 text-[12px]"
        />
      </div>
    </li>
  );
}
