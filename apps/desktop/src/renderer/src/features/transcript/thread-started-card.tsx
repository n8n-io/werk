import {MessagesSquareIcon} from 'lucide-react';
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
import {host} from '@/lib/host';
import {cn} from '@/lib/utils';

/** Inner content height the opening prompt peeks at before fading behind "Expand" (~124px including inset padding). */
const COLLAPSED_PX = 104;

/**
 * The opening prompt of a thread started by another thread: a right-aligned framed card naming the
 * parent thread (with a link back to it, even across worktrees or workspaces) and showing a peek of
 * the handoff prompt that expands in place.
 */
export function ThreadStartedCard({
  threadId,
  title,
  text,
  itemId,
}: {
  /** The parent thread that started this one. */
  threadId: string;
  /** Parent thread title captured when this thread was started, used as fallback if the parent is gone. */
  title: string;
  text: string;
  itemId: string;
}): ReactElement {
  const id = useId();
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [openForId, setOpenForId] = useState<string | null>(null);
  const open = openForId === itemId;

  const threads = useContext(ThreadsContext);
  const parent = threads.find(t => t.id === threadId);
  const displayTitle = parent?.title || title || 'Untitled';
  const hasBody = text.trim().length > 0;

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;

    const measure = () => setOverflows(el.scrollHeight > COLLAPSED_PX + 16);
    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => observer.disconnect();
  }, [text]);

  const collapsed = overflows && !open;

  return (
    <div className="my-2 w-[656px] max-w-full self-end overflow-hidden rounded-[16px] rounded-br-[6px] border border-hairline bg-surface-card">
      <div className="flex items-center justify-between gap-2 px-4 pt-2.5 pb-2">
        <div className="flex min-w-0 items-center gap-1.5 type-caption">
          <MessagesSquareIcon size={12} className="shrink-0 text-muted-soft" />
          <span className="shrink-0 text-muted-soft">Started by</span>
          {parent ? (
            <button
              type="button"
              title={
                parent.archivedAt
                  ? `Open archived thread "${displayTitle}"`
                  : `Open "${displayTitle}"`
              }
              onClick={() => void host.openThread(threadId).catch(() => {})}
              className="group inline-flex min-w-0 cursor-pointer items-center gap-0.5 rounded-sm font-medium text-ink underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
            >
              <span className="truncate">{displayTitle}</span>
              <ChevronRightIcon
                size={11}
                className="shrink-0 text-muted-soft transition-transform duration-(--duration-fast) ease-(--ease-out) group-hover:translate-x-0.5 group-hover:text-ink"
              />
            </button>
          ) : (
            <span
              className="min-w-0 truncate font-medium text-muted-ink"
              title={displayTitle}
            >
              {displayTitle}
            </span>
          )}
        </div>
      </div>

      {hasBody && (
        <div
          id={`${id}-brief`}
          className="mx-2 mb-2 rounded-[12px] border border-hairline-soft bg-surface px-3.5 py-2.5 type-small wrap-break-word text-ink"
        >
          <div className="relative flex flex-col gap-2">
            {overflows && (
              <div
                className={cn(
                  'order-2 flex justify-center',
                  collapsed
                    ? 'pointer-events-none absolute inset-x-0 bottom-0 z-10 items-end bg-linear-to-t from-surface from-35% via-surface/90 via-65% to-transparent pt-9 pb-0.5'
                    : 'items-center',
                )}
              >
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={`${id}-brief`}
                  onClick={() =>
                    setOpenForId(cur => (cur === itemId ? null : itemId))
                  }
                  className="pointer-events-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 type-caption text-muted-ink transition-colors duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
                >
                  <span>{open ? 'Collapse' : 'Expand'}</span>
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
                data-quote="message"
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
