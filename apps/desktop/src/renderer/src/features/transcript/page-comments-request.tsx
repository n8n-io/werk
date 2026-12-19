import {MessageSquareIcon} from 'lucide-react';
import {type ReactElement, useId, useState} from 'react';

import type {PageCommentsMessage} from '@/lib/page-comments-message';
import {cn} from '@/lib/utils';

import {requestLinkClass as linkClass} from './file-groups';

/** Comments shown before "Show more" when a batch has several. */
const VISIBLE_COMMENTS = 3;

/**
 * A sent page-comment batch in the same outer-card + inset-panel frame as `CommitRequestCard`: a header with the
 * count and version pill, and an inset panel showing the page title and each comment cleanly, with the raw prompt
 * (including DOM selectors and agent instructions) behind "Show details".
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
  const [details, setDetails] = useState(false);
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
    <div className="w-[480px] max-w-full overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-4 pt-2.5 pb-2">
        <MessageSquareIcon size={14} className="shrink-0 text-muted-ink" />
        <span className="min-w-0 truncate type-small font-medium text-ink">
          {title}
        </span>
        {count > 1 && (
          <span className="shrink-0 type-caption text-muted-ink">
            · {count}
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-2 type-caption text-muted-soft">
          <span className="inline-flex h-5 items-center rounded-full border border-hairline-soft bg-surface px-2 font-mono text-[11.5px] text-muted-ink">
            v{message.version}
          </span>
        </span>
      </div>

      <div className="mx-2 mb-2 flex flex-col gap-2.5 rounded-[12px] border border-hairline-soft bg-surface px-3 py-2.5">
        <div className="flex flex-col gap-1.5">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <p className="min-w-0 truncate type-small font-medium text-ink">
              {message.title}
            </p>
            {message.pageLabel && (
              <span className="shrink-0 type-caption text-muted-soft">
                · {message.pageLabel}
              </span>
            )}
          </div>

          <ul className="flex flex-col gap-1.5">
            {visible.map(item => (
              <li key={item.n} className="flex min-w-0 items-baseline gap-2">
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-soft">
                  #{item.n}
                </span>
                <p
                  className={cn(
                    'min-w-0 flex-1 type-small whitespace-pre-wrap wrap-break-word text-pretty text-muted-ink',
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

        {details && (
          <div
            id={`${id}-details`}
            className="-mx-1 overflow-hidden rounded-[8px] border border-hairline-soft bg-surface-card/60"
          >
            <pre className="max-h-[240px] overflow-auto px-2.5 py-2 font-mono text-[11px] leading-[1.45] wrap-break-word whitespace-pre-wrap text-muted-ink">
              {text}
            </pre>
          </div>
        )}

        <div className="flex items-center gap-3">
          {(hasMore || longSingle) && (
            <button
              type="button"
              aria-expanded={more}
              onClick={() => setMore(m => !m)}
              className={linkClass}
            >
              {more ? 'Show less' : moreLabel}
            </button>
          )}
          <button
            type="button"
            aria-expanded={details}
            aria-controls={`${id}-details`}
            onClick={() => setDetails(d => !d)}
            className={linkClass}
          >
            {details ? 'Hide details' : 'Show details'}
          </button>
        </div>
      </div>
    </div>
  );
}
