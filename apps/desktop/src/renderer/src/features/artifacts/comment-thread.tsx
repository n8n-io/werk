import {
  type CommentThread,
  isUnsent,
} from '@n8n-loop/protocol/host-api/comments';
import {cn} from 'cn';
import {
  ArrowUpIcon,
  CheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';

import {AGENT_NAME, useSendNow} from './comment-store';
import type {Progress} from './use-page-comments';

const MENTION = `@${AGENT_NAME.toLowerCase()}`;

function Avatar({who}: {who: 'user' | 'agent'}) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-full type-caption font-semibold',
        who === 'user'
          ? 'bg-success-ink text-canvas'
          : 'bg-accent-3 text-on-accent-3',
      )}
    >
      {who === 'user' ? 'Y' : AGENT_NAME[0]}
    </span>
  );
}

type Tone = 'warn' | 'done' | 'agent' | 'plain';

/** Where a thread stands, as a short label for its tag. */
function stateOf(
  t: CommentThread,
  found: boolean,
  progress: Progress | null,
): [string, Tone] {
  if (!found) return ['Outdated', 'warn'];
  if (t.status === 'resolved') return ['Resolved', 'done'];
  if (isUnsent(t)) return ['Unsent', 'warn'];
  if (progress === 'working') return [`${AGENT_NAME} is working`, 'agent'];
  if (progress === 'waiting') return ['Waiting', 'plain'];
  if (t.messages.at(-1)?.author === 'agent')
    return [`${AGENT_NAME} replied`, 'agent'];

  return ['Sent', 'plain'];
}

const TONES: Record<Tone, string> = {
  warn: 'bg-warning-soft text-warning-ink',
  done: 'bg-success-soft text-success-ink',
  agent: 'bg-accent-3/20 text-cta',
  plain: 'bg-floor-hover text-muted-ink',
};

export function StateTag({
  t,
  found,
  progress,
}: {
  t: CommentThread;
  found: boolean;
  progress: Progress | null;
}) {
  const [label, tone] = stateOf(t, found, progress);

  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 type-caption leading-5',
        TONES[tone],
      )}
    >
      {progress === 'working' && (
        <LoaderCircleIcon size={10} className="animate-spin" />
      )}
      {progress === 'waiting' && <ClockIcon size={10} />}
      {label}
    </span>
  );
}

/**
 * Where a comment or a reply is written. Enter posts it, Shift+Enter starts a new line. With "Send to Loop" ticked
 * it goes to the agent at once; unticked, it stays unsent until the user sends it from the bar under the page.
 */
export function Composer({
  isNew,
  onSubmit,
  onCancel,
}: {
  isNew: boolean;
  onSubmit: (text: string, sendNow: boolean) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState('');
  const [sendNow, setSendNow] = useSendNow();
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    area.current?.focus({preventScroll: true});
  }, []);

  const submit = () => {
    const t = text.trim();
    if (!t) return;
    onSubmit(t, sendNow);
    setText('');
  };

  return (
    <div className="px-3 py-2.5">
      {sendNow && (
        <span className="mb-1 inline-block rounded-md bg-accent-3/20 px-1.5 type-small text-cta">
          {MENTION}
        </span>
      )}
      <textarea
        ref={area}
        aria-label={isNew ? 'Comment' : 'Reply'}
        value={text}
        placeholder={isNew ? 'Add a comment' : 'Reply'}
        rows={2}
        onChange={e => setText(e.target.value)}
        onKeyDown={e => {
          // The page tab has its own keys (C, Escape); typing here must not reach them.
          e.stopPropagation();

          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        className="block w-full resize-none border-0 bg-transparent type-small text-ink outline-none placeholder:text-muted-soft"
      />
      <div className="mt-1 flex items-center gap-2">
        <label className="flex cursor-pointer items-center gap-2 type-small whitespace-nowrap text-ink select-none">
          <input
            type="checkbox"
            checked={sendNow}
            onChange={e => setSendNow(e.target.checked)}
            className="size-4 accent-(--color-cta)"
          />
          Send to {AGENT_NAME}
        </label>
        <span className="flex-1" />
        <button
          type="button"
          aria-label={sendNow ? `Send to ${AGENT_NAME}` : 'Post'}
          title={sendNow ? `Send to ${AGENT_NAME} (↵)` : 'Post, unsent (↵)'}
          disabled={!text.trim()}
          onClick={submit}
          className="grid size-7 place-items-center rounded-full bg-cta text-on-cta transition-opacity disabled:opacity-30"
        >
          <ArrowUpIcon size={14} />
        </button>
      </div>
    </div>
  );
}

/** A thread nobody but the user has seen yet, so it can still be deleted. */
const neverSent = (t: CommentThread) =>
  t.messages.every(m => m.author === 'user' && m.state === 'unsent');

const quiet =
  'h-6 rounded-full px-2 type-caption text-muted-ink hover:bg-floor-hover hover:text-ink';

/** A thread in full: its messages, what the agent does with it, and a box to reply. */
export function ThreadView({
  t,
  found,
  progress,
  onReply,
  onStatus,
  onDelete,
  onClose,
}: {
  t: CommentThread;
  found: boolean;
  progress: Progress | null;
  onReply: (text: string, sendNow: boolean) => void;
  onStatus: (status: 'open' | 'resolved') => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const open = t.status === 'open';

  return (
    <div>
      <div className="flex items-center gap-1.5 px-3 pt-2.5">
        <span className="type-caption text-muted-ink">#{t.n}</span>
        <StateTag t={t} found={found} progress={progress} />
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => onStatus(open ? 'resolved' : 'open')}
          className={cn(quiet, 'flex items-center gap-1')}
        >
          {open && <CheckIcon size={12} />}
          {open ? 'Resolve' : 'Reopen'}
        </button>
        {neverSent(t) && (
          <button type="button" onClick={onDelete} className={quiet}>
            Delete
          </button>
        )}
        <button
          type="button"
          aria-label="Close comment"
          onClick={onClose}
          className="grid size-6 place-items-center rounded-full text-muted-ink hover:bg-floor-hover hover:text-ink"
        >
          <XIcon size={13} />
        </button>
      </div>
      <div className="max-h-72 overflow-y-auto py-1">
        {t.messages.map(m => (
          <div key={m.id} className="flex gap-2.5 px-3 py-2">
            <Avatar who={m.author} />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 type-caption text-muted-ink">
                <span className="font-medium text-ink">
                  {m.author === 'agent' ? AGENT_NAME : 'You'}
                </span>
                {m.state === 'unsent' && <span>· unsent</span>}
              </div>
              <p className="type-small break-words whitespace-pre-wrap text-prose">
                {m.author === 'user' && m.state === 'sent' && (
                  <span className="mr-1 rounded-md bg-accent-3/20 px-1 text-cta">
                    {MENTION}
                  </span>
                )}
                {m.text}
              </p>
            </div>
          </div>
        ))}
        {progress && (
          <div className="flex items-center gap-2.5 px-3 py-2 type-small text-muted-ink">
            <Avatar who="agent" />
            {progress === 'working' ? (
              <LoaderCircleIcon size={13} className="animate-spin" />
            ) : (
              <ClockIcon size={13} />
            )}
            {progress === 'working'
              ? `${AGENT_NAME} is working on it`
              : 'Waits for the current response'}
          </div>
        )}
      </div>
      <div className="border-t border-hairline-soft">
        <Composer
          key={t.messages.length}
          isNew={false}
          onSubmit={onReply}
          onCancel={onClose}
        />
      </div>
    </div>
  );
}
