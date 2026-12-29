import {MessageSquareIcon} from 'lucide-react';
import {
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {BOT_ROW} from '@/components/bot-row';
import {ChevronRightIcon} from '@/components/icons';
import {Markdown} from '@/components/markdown';
import {RunCard, RunMark} from '@/features/threads/started-card';
import {host} from '@/lib/host';
import {cn} from '@/lib/utils';

/**
 * A thread this bot handed work to came back with its answer: the started-thread card's frame (header, then the thread's
 * row, a click opening it), with the report under the row, cut short until asked for the rest. In a bot's conversation
 * its face sits on the left, as beside its bubbles and the requests it gets.
 */
export function ThreadReportCard({
  avatar,
  threadId,
  title,
  failed,
  text,
}: {
  avatar?: ReactNode;
  threadId: string;
  title: string;
  failed?: boolean;
  text: string;
}): ReactElement {
  const card = (
    <RunCard
      icon={<MessageSquareIcon size={14} />}
      label="Thread"
      progress={failed ? "couldn't finish" : 'reported back'}
    >
      <button
        type="button"
        onClick={() => void host.openThread(threadId)}
        className="group flex w-full cursor-pointer items-center gap-2.5 px-3 py-2.5 text-left transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover"
      >
        <RunMark state={failed ? 'stopped' : 'done'} />
        <span className="min-w-0 flex-1 truncate type-small font-medium text-ink">
          {title}
        </span>
        <ChevronRightIcon
          size={14}
          className="shrink-0 text-muted-ink transition-colors duration-(--duration-fast) group-hover:text-ink"
        />
      </button>
      <Report text={text} />
    </RunCard>
  );

  if (!avatar) return <div className="my-1">{card}</div>;

  return (
    <div className={cn(BOT_ROW, 'w-full')}>
      {/* At the size and drop of a bot's face beside its bubbles, in line with the card's first line. */}
      <span className="mt-2.5 flex size-[22px] shrink-0">{avatar}</span>
      <div className="min-w-0 flex-1">{card}</div>
    </div>
  );
}

/** The thread's answer, rendered: a few lines until asked for the rest, faded where it's cut. */
function Report({text}: {text: string}): ReactElement {
  const body = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [long, setLong] = useState(false);

  useLayoutEffect(() => {
    const el = body.current;
    if (!el || full) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);

    return () => observer.disconnect();
  }, [text, full]);

  return (
    <div className="border-t border-hairline-soft">
      <div
        ref={body}
        className={cn(
          'px-3 pt-2 pb-2.5 type-small leading-[1.6] wrap-break-word text-body-strong',
          !full && 'max-h-[120px] overflow-hidden',
          !full && long && 'mask-b-from-60%',
        )}
      >
        <Markdown text={text} />
      </div>
      {(long || full) && (
        <button
          type="button"
          aria-expanded={full}
          onClick={() => setFull(f => !f)}
          className="w-fit cursor-pointer px-3 pb-2.5 type-caption text-muted-soft transition-[color] duration-(--duration-fast) hover:text-ink"
        >
          {full ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
