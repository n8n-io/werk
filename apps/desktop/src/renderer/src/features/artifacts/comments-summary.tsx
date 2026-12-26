import {
  anchorLabel,
  type CommentThread,
  isUnsent,
} from '@n8n-werk/protocol/host-api/comments';
import {cn} from 'cn';
import {
  ChevronDownIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
  LoaderCircleIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  SendIcon,
} from 'lucide-react';
import {Fragment, type ReactNode, useState} from 'react';

import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {CommentPin, QUOTE_TAG} from '@/features/comments/comment-pin';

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

function FilterTabs({
  value,
  openCount,
  onChange,
}: {
  value: Filter;
  openCount: number;
  onChange: (v: Filter) => void;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Which comments"
      className="inline-flex items-center gap-0.5"
    >
      {FILTERS.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn(
            'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-sm) px-2 type-caption whitespace-nowrap transition-colors',
            value === v
              ? 'bg-selected font-medium text-ink'
              : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
          )}
        >
          <span>{text}</span>
          {v === 'open' && openCount > 0 && (
            <span className="text-muted-soft tabular-nums">{openCount}</span>
          )}
        </button>
      ))}
    </div>
  );
}

/** Short, human-readable label for where a comment is pinned, without raw HTML tag noise. */
function targetSummary(t: CommentThread): string {
  if (t.anchor.kind === 'element') {
    const clean = t.anchor.text.replace(/\s+/g, ' ').trim();
    if (clean) return clean;
  }

  return anchorLabel(t.anchor);
}

/**
 * Dropdown of the comments on a page, opened from the toolbar next to Comment: unsent ones first, then the rest in
 * the order of their pins down the page, then the ones whose element this version no longer has.
 */
export function CommentsMenu({
  commenting,
  onToggleCommenting,
  threads,
  places,
  version,
  activeId,
  progress,
  detail,
  onActive,
  showResolved = false,
  onToggleShowResolved,
  onSendOne,
  onSendAll,
}: {
  commenting: boolean;
  onToggleCommenting: () => void;
  threads: CommentThread[];
  places: Map<string, Place>;
  version: number;
  activeId: string | null;
  progress: (t: CommentThread) => Progress | null;
  /** The open thread, shown here when its pin has no place on the page. */
  detail?: ReactNode;
  onActive: (id: string) => void;
  showResolved?: boolean;
  onToggleShowResolved?: () => void;
  onSendOne?: (t: CommentThread) => void;
  onSendAll?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>('open');
  const openCount = threads.filter(t => t.status === 'open').length;
  const resolvedCount = threads.filter(
    t => t.status === 'resolved' && places.get(t.id)?.found !== false,
  ).length;

  const shown = threads.filter(t => matches(t, filter));
  const found = (t: CommentThread) => places.get(t.id)?.found !== false;
  const here = shown
    .filter(found)
    .sort((a, b) => (places.get(a.id)?.y ?? 0) - (places.get(b.id)?.y ?? 0));

  const unsent = here.filter(t => t.status === 'open' && isUnsent(t));
  const groups: [string | null, CommentThread[]][] = [
    ['Unsent', unsent],
    [unsent.length ? 'Sent' : null, here.filter(t => !unsent.includes(t))],
    ['Not on this version', shown.filter(t => !found(t))],
  ];

  const row = (t: CommentThread) => {
    const replies = t.messages.length - 1;
    const canSend = t.status === 'open' && isUnsent(t) && !!onSendOne;
    const isActive = activeId === t.id;

    return (
      <li
        key={t.id}
        className={cn(
          'group/row flex w-full items-start transition-colors hover:bg-floor-hover',
          isActive && 'bg-selected/70',
        )}
      >
        <button
          type="button"
          onClick={() => {
            onActive(t.id);
            if (found(t)) setOpen(false);
          }}
          className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 px-2.5 py-2 text-left"
        >
          <span className="mt-[1px]">
            <CommentPin n={t.n} active={isActive} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col items-start gap-1">
            <span className="line-clamp-2 type-small leading-snug text-ink">
              {t.messages[0]?.text}
            </span>
            <span className="flex w-full min-w-0 items-center gap-1.5 type-caption text-muted-soft">
              <span className={cn(QUOTE_TAG, 'min-w-0 shrink type-caption')}>
                {targetSummary(t)}
              </span>
              <StateTag t={t} found={found(t)} progress={progress(t)} />
              {replies > 0 && (
                <span className="shrink-0 whitespace-nowrap">
                  · {plural(replies, 'reply', 'replies')}
                </span>
              )}
              {t.version !== version && (
                <span className="shrink-0 whitespace-nowrap">
                  · v{t.version}
                </span>
              )}
            </span>
          </span>
        </button>
        {canSend && (
          <button
            type="button"
            onClick={() => onSendOne(t)}
            title="Send to agent"
            aria-label={`Send comment #${t.n} to agent`}
            className="mt-2 mr-2 inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-sm) border border-hairline-soft bg-surface-card px-2 type-caption text-muted-ink opacity-75 transition-all group-hover/row:opacity-100 hover:border-hairline hover:bg-surface-strong hover:text-ink focus-visible:opacity-100"
          >
            <SendIcon size={11} />
            <span>Send</span>
          </button>
        )}
      </li>
    );
  };

  const label = openCount ? `Comments (${openCount} open)` : 'Comments';

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <div className="inline-flex h-7 shrink-0 items-stretch overflow-hidden rounded-full border border-hairline-soft bg-surface transition-colors">
        {resolvedCount > 0 && onToggleShowResolved && (
          <button
            type="button"
            aria-pressed={showResolved}
            onClick={onToggleShowResolved}
            title={
              showResolved
                ? 'Hide resolved comments on page'
                : 'Show resolved comments on page'
            }
            className={cn(
              'flex cursor-pointer items-center gap-1.5 border-r border-hairline-soft px-2.5 type-caption transition-colors',
              showResolved
                ? 'bg-selected text-ink'
                : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
            )}
          >
            {showResolved ? <EyeOffIcon size={12} /> : <EyeIcon size={12} />}
            <span>{showResolved ? 'Hide resolved' : 'Show resolved'}</span>
            <span className="text-muted-soft tabular-nums">
              {resolvedCount}
            </span>
          </button>
        )}
        <button
          type="button"
          aria-pressed={commenting}
          onClick={onToggleCommenting}
          title="Comment (C)"
          className={cn(
            'flex cursor-pointer items-center gap-1.5 px-2.5 type-caption transition-colors',
            commenting ? 'bg-cta text-on-cta' : 'text-ink hover:bg-floor-hover',
          )}
        >
          <MessageSquarePlusIcon size={13} />
          Comment
        </button>
        <PopoverTrigger
          aria-label={label}
          title={label}
          className={cn(
            'flex cursor-pointer items-center gap-1 border-l border-hairline-soft pr-2.5 pl-2 type-caption tabular-nums transition-colors',
            open ? 'bg-selected text-ink' : 'text-ink hover:bg-floor-hover',
          )}
        >
          {openCount > 0 && <span>{openCount}</span>}
          <ChevronDownIcon size={12} className="text-muted-ink" />
        </PopoverTrigger>
      </div>
      <PopoverContent
        aria-label="Comments"
        align="end"
        sideOffset={6}
        className="flex max-h-[min(28rem,calc(var(--available-height)-0.5rem))] w-[340px] flex-col gap-0 overflow-hidden bg-surface-card p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-hairline-soft px-2.5 py-2">
          <span className="pl-0.5 type-caption font-medium text-muted-ink">
            Comments
          </span>
          <FilterTabs
            value={filter}
            openCount={openCount}
            onChange={setFilter}
          />
        </div>
        {detail && (
          <div className="mx-1.5 mt-1.5 overflow-hidden rounded-(--radius-sm) border border-hairline bg-surface-card">
            {detail}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5">
          {groups.map(([title, list]) =>
            list.length ? (
              <Fragment key={title ?? 'rest'}>
                {title && (
                  <div className="flex items-center justify-between gap-2 px-2 pt-2 pb-1 first:pt-0.5">
                    <span className="type-caption font-medium text-muted-soft">
                      {title}
                    </span>
                    {title === 'Unsent' && onSendAll && (
                      <button
                        type="button"
                        onClick={() => {
                          onSendAll();
                          setOpen(false);
                        }}
                        className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-(--radius-sm) px-1.5 type-caption font-medium text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
                      >
                        <SendIcon size={11} />
                        <span>Send all to agent</span>
                      </button>
                    )}
                  </div>
                )}
                <ul className="divide-y divide-hairline-soft overflow-hidden rounded-[10px] border border-hairline-soft bg-surface">
                  {list.map(row)}
                </ul>
              </Fragment>
            ) : null,
          )}
          {!shown.length && (
            <p className="px-2 py-6 text-center type-caption text-muted-soft">
              {filter === 'resolved'
                ? 'No resolved comments yet.'
                : 'No comments yet. Press C, then click the page.'}
            </p>
          )}
        </div>
        {shown.length > 0 && (
          <div className="flex items-center justify-between border-t border-hairline-soft px-3 py-1.5 type-caption text-muted-soft">
            <span>Select a comment to jump to its pin</span>
            <kbd className="rounded bg-floor px-1 py-0.5 font-mono text-[10px] text-muted-ink">
              C
            </kbd>
          </div>
        )}
      </PopoverContent>
    </Popover>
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
          <LoaderCircleIcon
            size={13}
            className="animate-spin text-attention-ink"
          />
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
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-full bg-ink px-3 type-caption font-medium text-surface transition-colors hover:bg-ink/85"
          >
            <SendIcon size={12} />
            Send to agent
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
