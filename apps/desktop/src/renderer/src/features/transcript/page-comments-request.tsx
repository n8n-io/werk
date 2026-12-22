import {ChevronRightIcon, MessageSquareIcon} from 'lucide-react';
import {type ReactElement, useId, useState} from 'react';

import {CodePre} from '@/components/code-block';
import {CommentPin} from '@/features/comments/comment-pin';
import type {PageCommentsMessage} from '@/lib/page-comments-message';
import {cn} from '@/lib/utils';

import {requestLinkClass as linkClass} from './file-groups';

/** Comments shown before "Show all" when a batch has several. */
const VISIBLE_COMMENTS = 3;

/**
 * A sent page-comment batch aligned with `CommentsMessageCard`: outer card header with the count and version pill,
 * an inset hairline-divided list with numbered teardrop pins, and the raw prompt behind "What the agent sees".
 */
export function PageCommentsRequestCard({
  message,
  text,
}: {
  message: PageCommentsMessage;
  /** The full message sent to the agent. */
  text: string;
}): ReactElement {
  const id = useId();
  const [more, setMore] = useState(false);

  const count = message.items.length;
  const title = count === 1 ? 'Page comment' : 'Page comments';
  const hasMore = count > VISIBLE_COMMENTS;
  const moreLabel = hasMore ? `Show all ${count}` : 'Show more';
  const visible = more
    ? message.items
    : message.items.slice(0, VISIBLE_COMMENTS);

  const longSingle =
    count === 1 &&
    ((message.items[0]?.text.split('\n').length ?? 0) > 4 ||
      (message.items[0]?.text.length ?? 0) > 280);

  return (
    <div className="w-full overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-4 pt-3 pb-2 type-small font-medium text-ink">
        <MessageSquareIcon size={14} className="shrink-0 text-muted-ink" />
        <span className="min-w-0 truncate">{title}</span>
        {count > 0 && (
          <span className="shrink-0 type-caption font-normal text-muted-ink">
            · {count}
          </span>
        )}
        <span className="ml-auto inline-flex h-5 shrink-0 items-center rounded-full border border-hairline-soft bg-surface px-2 font-mono text-[11px] font-normal text-muted-ink">
          v{message.version}
        </span>
      </div>

      <div className="mx-2 mb-2 overflow-hidden rounded-[12px] border border-hairline-soft bg-surface">
        <div className="flex min-w-0 items-baseline gap-1.5 border-b border-hairline-soft bg-surface-card/40 px-3 py-2">
          <p className="min-w-0 truncate type-caption font-medium text-ink">
            {message.title}
          </p>
          {message.pageLabel && (
            <span className="shrink-0 type-caption text-muted-soft">
              · {message.pageLabel}
            </span>
          )}
        </div>

        <ul className="divide-y divide-hairline-soft">
          {visible.map(item => (
            <li key={item.n} className="flex items-start gap-2.5 px-3 py-2.5">
              <div className="mt-[1px]">
                <CommentPin n={item.n} />
              </div>
              <p
                className={cn(
                  'min-w-0 flex-1 type-small leading-snug whitespace-pre-wrap wrap-break-word text-pretty text-ink',
                  longSingle && !more && 'line-clamp-4',
                  longSingle && more && 'max-h-[240px] overflow-y-auto pr-1',
                )}
              >
                {item.text}
              </p>
            </li>
          ))}
        </ul>
      </div>

      <div className="flex flex-col gap-1 px-4 pt-0.5 pb-3">
        {(hasMore || longSingle) && (
          <button
            type="button"
            aria-expanded={more}
            onClick={() => setMore(m => !m)}
            className={cn(linkClass, 'w-fit')}
          >
            {more ? 'Show less' : moreLabel}
          </button>
        )}
        <details id={`${id}-details`} className="group/sees">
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
    </div>
  );
}
