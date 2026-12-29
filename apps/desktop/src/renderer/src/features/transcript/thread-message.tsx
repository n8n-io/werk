import {MessageSquareIcon} from 'lucide-react';
import {
  type ReactElement,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {ChevronDownIcon, ChevronRightIcon} from '@/components/icons';
import {Markdown} from '@/components/markdown';
import {ThreadsContext} from '@/features/threads/threads-context';
import {cn} from '@/lib/utils';

import {revealIn, useRevealTarget} from './reveal';

/** Inner content height a long incoming thread message peeks at before fading behind "Show more". */
const COLLAPSED_PX = 128;

/**
 * A message another of the user's threads sent here, once the user approved it: a right-aligned
 * framed card (matching `ThreadStartedCard` and `BotThreadMessage`) naming the sender thread with
 * a link back to the card where it sent this, and an inset body that collapses long handoffs behind
 * a fade and a "Show more" / "Show less" toggle.
 */
export function ThreadMessage({
  threadId,
  title,
  text,
  itemId,
}: {
  /** The thread that sent it. */
  threadId: string;
  title: string;
  text: string;
  itemId?: string;
}): ReactElement {
  const id = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const stateKey = itemId ?? `${threadId}:${text.slice(0, 64)}`;
  const [openForKey, setOpenForKey] = useState<string | null>(null);
  const open = openForKey === stateKey;

  const threads = useContext(ThreadsContext);
  const sender = threads.find(t => t.id === threadId);
  const displayTitle = sender?.title || title || 'Untitled';
  const hasBody = text.trim().length > 0;
  const target = useRevealTarget(text);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const measure = () => setOverflows(el.scrollHeight > COLLAPSED_PX + 20);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => observer.disconnect();
  }, [text]);

  const collapsed = overflows && !open;

  return (
    <div
      ref={target}
      className="my-2 w-fit max-w-[80%] self-end overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card max-md:max-w-[92%]"
    >
      <div className="flex items-center justify-between gap-2 px-4 pt-2.5 pb-2">
        <div className="flex min-w-0 items-center gap-1.5 type-caption">
          <MessageSquareIcon size={12} className="shrink-0 text-muted-soft" />
          <span className="shrink-0 text-muted-soft">From</span>
          {sender ? (
            <button
              type="button"
              title={
                sender.archivedAt
                  ? `Open archived thread "${displayTitle}" at this message`
                  : `Open "${displayTitle}" at this message`
              }
              onClick={e => revealIn(threadId, text, e.currentTarget)}
              className="group inline-flex min-w-0 cursor-pointer items-center gap-0.5 rounded-sm font-medium text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              <span className="truncate">{displayTitle}</span>
              <ChevronRightIcon
                size={11}
                className="shrink-0 text-muted-soft transition-transform duration-(--duration-fast) ease-(--ease-out) group-hover:translate-x-0.5 group-hover:text-ink"
              />
            </button>
          ) : (
            // Archived or deleted since: named, but there's nothing to open.
            <span
              className="min-w-0 truncate font-medium text-muted-ink"
              title={displayTitle}
            >
              {displayTitle}
            </span>
          )}
        </div>
        <span className="inline-flex h-5 shrink-0 items-center rounded-full border border-hairline-soft bg-surface px-2 type-caption text-muted-soft">
          Thread
        </span>
      </div>

      {hasBody && (
        <div
          id={`${id}-body`}
          className="mx-2 mb-2 rounded-[12px] border border-hairline-soft bg-surface px-3.5 py-2.5 type-small wrap-break-word text-ink"
        >
          <div className="relative flex flex-col gap-2">
            {overflows && (
              <div
                className={cn(
                  'order-2 flex justify-center',
                  collapsed
                    ? 'pointer-events-none absolute inset-x-0 bottom-0 z-10 items-end bg-linear-to-t from-surface from-35% via-surface/90 via-65% to-transparent pt-10 pb-0.5'
                    : 'items-center',
                )}
              >
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={`${id}-body`}
                  onClick={() =>
                    setOpenForKey(cur => (cur === stateKey ? null : stateKey))
                  }
                  className="pointer-events-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 type-caption text-muted-ink transition-colors duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  <span>{open ? 'Show less' : 'Show more'}</span>
                  <ChevronDownIcon
                    size={12}
                    className={cn(
                      'transition-transform duration-(--duration-fast) ease-(--ease-out)',
                      open && 'rotate-180',
                    )}
                  />
                </button>
              </div>
            )}

            <div
              className={cn('order-1', collapsed && 'overflow-hidden')}
              style={collapsed ? {maxHeight: COLLAPSED_PX} : undefined}
            >
              <div
                ref={contentRef}
                data-quote={itemId ? 'message' : undefined}
                data-quote-item={itemId}
              >
                <Markdown text={text} />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
