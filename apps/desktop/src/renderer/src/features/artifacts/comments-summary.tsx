import {
  anchorLabel,
  type CommentThread,
  isUnsent,
} from '@n8n-loop/protocol/host-api/comments';
import {cn} from 'cn';
import {
  ClockIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  SendIcon,
} from 'lucide-react';
import {Fragment, type ReactNode, useState} from 'react';

import {AGENT_NAME} from './comment-store';
import {StateTag} from './comment-thread';
import type {Place, Progress} from './use-page-comments';

type Filter = 'open' | 'resolved' | 'all';

const FILTERS: [Filter, string][] = [
  ['open', 'Open'],
  ['resolved', 'Resolved'],
  ['all', 'All'],
];

const matches = (t: CommentThread, filter: Filter) =>
  filter === 'all' || t.status === filter;

const plural = (n: number, one: string, many = `${one}s`) =>
  `${n} ${n === 1 ? one : many}`;

function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex gap-0.5 rounded-full border border-hairline p-0.5"
    >
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn(
            'h-6 shrink-0 rounded-full px-2.5 type-caption whitespace-nowrap transition-colors',
            value === v
              ? 'bg-selected font-medium text-ink'
              : 'text-muted-ink hover:text-ink',
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * The comments of a page beside it, always in view: unsent ones first, then the rest in the order of their pins
 * down the page, then the ones whose element this version no longer has.
 */
export function CommentsPanel({
  threads,
  places,
  version,
  activeId,
  progress,
  detail,
  onActive,
}: {
  threads: CommentThread[];
  places: Map<string, Place>;
  version: number;
  activeId: string | null;
  progress: (t: CommentThread) => Progress | null;
  /** The open thread, shown here when its pin has no place on the page. */
  detail?: ReactNode;
  onActive: (id: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>('open');
  const shown = threads.filter(t => matches(t, filter));
  const found = (t: CommentThread) => places.get(t.id)?.found !== false;
  const here = shown
    .filter(found)
    .sort((a, b) => (places.get(a.id)?.y ?? 0) - (places.get(b.id)?.y ?? 0));

  const unsent = here.filter(t => t.status === 'open' && isUnsent(t));
  const groups: [string | null, CommentThread[]][] = [
    ['Unsent', unsent],
    [unsent.length ? 'Others' : null, here.filter(t => !unsent.includes(t))],
    ['Not on this version', shown.filter(t => !found(t))],
  ];

  const row = (t: CommentThread) => {
    const replies = t.messages.length - 1;

    return (
      <button
        key={t.id}
        type="button"
        onClick={() => onActive(t.id)}
        className={cn(
          'flex w-full cursor-pointer gap-2.5 rounded-[10px] p-2.5 text-left transition-colors hover:bg-floor-hover',
          activeId === t.id && 'bg-selected',
        )}
      >
        <span
          className={cn(
            'grid size-5.5 shrink-0 place-items-center rounded-[50%_50%_50%_3px] type-caption font-semibold',
            t.status === 'resolved'
              ? 'bg-surface-strong text-muted-ink'
              : 'bg-success-ink text-canvas',
          )}
        >
          {t.n}
        </span>
        <span className="min-w-0">
          <span className="line-clamp-2 type-small text-prose">
            {t.messages[0]?.text}
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-1.5 type-caption text-muted-ink">
            <StateTag t={t} found={found(t)} progress={progress(t)} />
            <span className="truncate">{anchorLabel(t.anchor)}</span>
            {replies > 0 && (
              <span className="whitespace-nowrap">
                · {plural(replies, 'reply', 'replies')}
              </span>
            )}
            {t.version !== version && <span>· from v{t.version}</span>}
          </span>
        </span>
      </button>
    );
  };

  return (
    <aside
      aria-label="Comments"
      className="flex w-[300px] shrink-0 flex-col border-l border-hairline-soft bg-surface"
    >
      <div className="flex items-baseline gap-2 px-3.5 pt-3 pb-1">
        <span className="type-small font-medium text-ink">Comments</span>
        <span className="type-caption text-muted-ink">
          {threads.filter(t => t.status === 'open').length} open
        </span>
      </div>
      <div className="px-3.5 pt-1.5">
        <Segmented
          label="Which comments"
          value={filter}
          options={FILTERS}
          onChange={setFilter}
        />
      </div>
      {detail && (
        <div className="mx-2 mt-2 overflow-hidden rounded-[12px] border border-hairline-strong bg-surface-card">
          {detail}
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 pt-1.5 pb-4">
        {groups.map(([title, list]) =>
          list.length ? (
            <Fragment key={title ?? 'rest'}>
              {title && (
                <div className="px-2.5 pt-3 pb-1 type-caption tracking-wide text-muted-soft uppercase first:pt-2">
                  {title}
                </div>
              )}
              {list.map(row)}
            </Fragment>
          ) : null,
        )}
        {!shown.length && (
          <p className="px-2.5 py-4 type-small text-muted-ink">
            {filter === 'resolved'
              ? 'No resolved comments.'
              : 'No comments. Press C, then click the page.'}
          </p>
        )}
      </div>
    </aside>
  );
}

/**
 * Over the bottom of the page: what the agent does with the comments sent to it, and the comments the user has not
 * sent yet, with the button that sends them.
 */
export function CommentsBar({
  working,
  waiting,
  unsent,
  onSend,
}: {
  /** Sent comments the agent works on now. */
  working: number;
  /** Sent comments behind the response that runs. */
  waiting: number;
  /** Comments not sent yet. */
  unsent: number;
  onSend: () => void;
}) {
  if (!working && !waiting && !unsent) return null;

  return (
    <div
      role="status"
      className={cn(
        'absolute bottom-6 left-1/2 z-30 flex -translate-x-1/2 items-center gap-3 rounded-full border border-hairline-strong bg-surface-strong py-1.5 pl-4 whitespace-nowrap shadow-(--shadow-lg)',
        unsent ? 'pr-1.5' : 'pr-4',
      )}
    >
      {working > 0 && (
        <span className="flex items-center gap-1.5 type-small text-ink">
          <LoaderCircleIcon size={13} className="animate-spin text-cta" />
          {AGENT_NAME} is working on {plural(working, 'comment')}
        </span>
      )}
      {waiting > 0 && (
        <span className="flex items-center gap-1.5 type-small text-muted-ink">
          <ClockIcon size={13} />
          {plural(waiting, 'comment')} wait for the current response
        </span>
      )}
      {unsent > 0 && (
        <>
          {(working > 0 || waiting > 0) && (
            <span aria-hidden className="h-4 w-px bg-hairline-strong" />
          )}
          <span className="type-small text-ink">
            {plural(unsent, 'unsent comment')}
          </span>
          <button
            type="button"
            onClick={onSend}
            className="flex h-7 items-center gap-1.5 rounded-full bg-cta px-3 type-caption font-medium text-on-cta"
          >
            <SendIcon size={12} />
            Send to {AGENT_NAME}
          </button>
        </>
      )}
    </div>
  );
}

/** The open comments on an artifact, on its card in the chat. */
export function CommentCount({count}: {count: number}) {
  if (!count) return null;

  return (
    <span
      className="flex shrink-0 items-center gap-1 rounded-full bg-floor-hover px-1.5 type-caption leading-5 text-ink"
      title={plural(count, 'open comment')}
    >
      <MessageSquareIcon size={11} />
      {count}
    </span>
  );
}
