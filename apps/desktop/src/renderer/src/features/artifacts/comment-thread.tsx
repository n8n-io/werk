import {
  type CommentThread,
  isUnsent,
} from '@n8n-werk/protocol/host-api/comments';
import {cn} from 'cn';
import {
  CheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  SparklesIcon,
  UserRoundIcon,
  XIcon,
} from 'lucide-react';

import {CommentEditor} from '@/features/comments';
import {CommentPin} from '@/features/comments/comment-pin';

import {AGENT_NAME} from './comment-store';
import type {Progress} from './use-page-comments';

const MENTION = '@n8n-werk';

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
  agent: 'bg-accent-3/20 text-attention-ink',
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
 * Where a comment or a reply is written: Loop's usual comment box, with "Add" to keep it unsent and
 * "Send to agent" right next to it to send immediately.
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
  return (
    <CommentEditor
      placeholder={isNew ? 'Add a comment…' : 'Reply…'}
      submitLabel="Add"
      secondaryAction={{
        label: 'Send to agent',
        onSubmit: text => onSubmit(text, true),
      }}
      footer={<span />}
      onSave={text => onSubmit(text, false)}
      onCancel={onCancel}
    />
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
      <div className="flex items-center gap-2 px-3 pt-2.5 pb-2">
        <span aria-label={`Comment #${t.n}`}>
          <CommentPin n={t.n} active={open} />
        </span>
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
      <div className="mx-2 mb-2 max-h-72 overflow-y-auto rounded-[12px] border border-hairline-soft bg-surface">
        <ul className="divide-y divide-hairline-soft">
          {t.messages.map(m => (
            <li key={m.id} className="space-y-1 px-3 py-2.5">
              <div className="flex items-center gap-1.5 type-caption text-muted-ink">
                {m.author === 'agent' ? (
                  <SparklesIcon size={11} className="text-attention-ink" />
                ) : (
                  <UserRoundIcon size={11} className="text-muted-ink" />
                )}
                <span className="font-medium text-ink">
                  {m.author === 'agent' ? AGENT_NAME : 'You'}
                </span>
                {m.state === 'unsent' && (
                  <span className="text-warning-ink">· unsent</span>
                )}
              </div>
              <p className="type-small leading-snug break-words whitespace-pre-wrap text-ink">
                {m.author === 'user' && m.state === 'sent' && (
                  <span className="mr-1 rounded-md bg-accent-3/20 px-1 text-attention-ink">
                    {MENTION}
                  </span>
                )}
                {m.text}
              </p>
            </li>
          ))}
          {progress && (
            <li className="flex items-center gap-1.5 px-3 py-2 type-caption text-muted-ink">
              {progress === 'working' ? (
                <LoaderCircleIcon
                  size={12}
                  className="animate-spin text-attention-ink"
                />
              ) : (
                <ClockIcon size={12} />
              )}
              {progress === 'working'
                ? `${AGENT_NAME} is working on it`
                : 'Waits for the current response'}
            </li>
          )}
        </ul>
      </div>
      <div className="flex flex-col gap-2 border-t border-hairline-soft pt-3 pr-3 pb-2 pl-4">
        <Composer
          key={t.id}
          isNew={false}
          onSubmit={onReply}
          onCancel={onClose}
        />
      </div>
    </div>
  );
}
