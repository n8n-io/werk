import type {
  ReviewAsk,
  ReviewAskReply,
} from '@n8n-werk/protocol/host-api/review';
import {SparklesIcon} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {Button} from '@/components/ui/button';
import {isSubmitEnter, useEnterSubmits} from '@/lib/send-key';

import {lineLabel} from './review';
import {getAskDraft, setAskDraft} from './review-drafts';

/** Plain text with `code` in backticks shown as code. */
export function Inline({text}: {text: string}) {
  return (
    <>
      {text.split(/(`[^`\n]+`)/).map((part, i) =>
        part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
          <code
            key={i}
            className="rounded bg-surface-strong px-1 font-mono text-[12px]"
          >
            {part.slice(1, -1)}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** One answer in the thread: waiting, failed, missing or the text. */
function Answer({turn, pending}: {turn: ReviewAskReply; pending: boolean}) {
  return (
    <div className="mt-3 border-t border-hairline pt-2.5 pr-2">
      <div className="flex h-6 items-center gap-1.5 type-caption">
        <SparklesIcon size={12} className="text-attention-ink" />
        <span className="font-medium text-muted-ink">Answer</span>
      </div>
      {pending ? (
        <p className="mt-1 animate-pulse text-muted-soft">
          Reading the change…
        </p>
      ) : turn.error ? (
        <p className="mt-1 text-error-ink">{turn.error}</p>
      ) : turn.answer === undefined ? (
        // Asked before a reload cut the answer off.
        <p className="mt-1 text-muted-soft">No answer. Ask again.</p>
      ) : (
        <p className="mt-1 leading-relaxed whitespace-pre-wrap text-pretty text-body">
          <Inline text={turn.answer} />
        </p>
      )}
    </div>
  );
}

/** The box under a finished answer to ask a follow-up in the same thread. */
function ReplyBox({
  askId,
  onReply,
}: {
  askId: string;
  onReply: (text: string) => void;
}) {
  const [text, setText] = useState(() => getAskDraft(`reply:${askId}`));

  const update = (next: string) => {
    setText(next);
    setAskDraft(`reply:${askId}`, next);
  };

  const submit = () => {
    if (!text.trim()) return;
    onReply(text.trim());
    update('');
  };

  return (
    <div className="mt-3 mr-2 flex items-end gap-1.5 rounded-[12px] border border-hairline py-1.5 pr-1.5 pl-3 focus-within:border-hairline-strong/30">
      <textarea
        dir="auto"
        value={text}
        rows={1}
        placeholder="Ask a follow-up…"
        className="block min-h-[24px] w-full resize-none self-center bg-transparent text-ink outline-none placeholder:text-muted-soft [field-sizing:content]"
        onChange={e => update(e.target.value)}
        onKeyDown={e => {
          if (isSubmitEnter(e)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      {text.trim() && (
        <Button size="sm" className="rounded-full px-3.5" onClick={submit}>
          Ask
        </Button>
      )}
    </div>
  );
}

const ACTION =
  'h-6 rounded-full px-2.5 text-muted-soft hover:text-ink disabled:opacity-40';

/**
 * A question about the change and its answer, in the same box as a review comment. The answer is for the reviewer
 * only; "Make it a comment" turns it into one for the agent to act on.
 */
export function AskCard({
  ask,
  answering,
  onDismiss,
  onReply,
  onMakeComment,
}: {
  ask: ReviewAsk;
  /** The latest question in the thread is still being answered. */
  answering: boolean;
  onDismiss: () => void;
  onReply?: (text: string) => void;
  onMakeComment?: () => void;
}) {
  const replies = ask.replies ?? [];
  const where =
    ask.startLine !== undefined && ask.endLine !== undefined && ask.side
      ? lineLabel({
          side: ask.side,
          startLine: ask.startLine,
          endLine: ask.endLine,
        })
      : undefined;

  const last = replies.at(-1) ?? ask;
  const done = !answering && last.answer !== undefined;

  return (
    <div className="group/comment rounded-[16px] border border-hairline bg-surface pt-2.5 pr-2 pb-3 pl-4 shadow-(--shadow-md)">
      <div className="flex h-6 items-center gap-1.5 type-caption text-muted-soft">
        <span className="font-medium text-muted-ink">You</span>
        {where && (
          <>
            <span aria-hidden>·</span>
            <span>{where}</span>
          </>
        )}
        <span aria-hidden>·</span>
        <span>Question</span>
        <span className="ml-auto flex items-center opacity-0 transition-opacity group-hover/comment:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          {onMakeComment && (
            <Button
              variant="ghost"
              size="sm"
              className={ACTION}
              disabled={!done}
              title="Turn this into a review comment for the agent to act on"
              onClick={onMakeComment}
            >
              Make it a comment
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className={`${ACTION} hover:text-error-ink`}
            onClick={onDismiss}
          >
            Dismiss
          </Button>
        </span>
      </div>
      <p className="mt-1 pr-2 whitespace-pre-wrap text-pretty text-ink">
        {ask.question}
      </p>
      <Answer turn={ask} pending={answering && replies.length === 0} />
      {replies.map((r, i) => (
        <div key={i}>
          <div className="mt-3 border-t border-hairline pt-2.5 pr-2">
            <div className="flex h-6 items-center type-caption font-medium text-muted-ink">
              You
            </div>
            <p className="mt-1 whitespace-pre-wrap text-pretty text-ink">
              {r.question}
            </p>
          </div>
          <Answer turn={r} pending={answering && i === replies.length - 1} />
        </div>
      ))}
      {onReply && !answering && <ReplyBox askId={ask.id} onReply={onReply} />}
    </div>
  );
}

/** Under a step's explanation: earlier questions about the step, then a box to ask one. */
export function StepAsk({
  draftKey,
  children,
  onAsk,
}: {
  draftKey: string;
  children: ReactNode;
  onAsk: (text: string) => void;
}) {
  const [text, setText] = useState(() => getAskDraft(`step:${draftKey}`));
  const [open, setOpen] = useState(
    () => getAskDraft(`step:${draftKey}`) !== '',
  );
  const enterSubmits = useEnterSubmits();

  const update = (next: string) => {
    setText(next);
    setAskDraft(`step:${draftKey}`, next);
  };

  const submit = () => {
    if (!text.trim()) return;
    onAsk(text.trim());
    update('');
  };

  return (
    <div className="flex max-w-[72ch] flex-col gap-2">
      {children}
      {open ? (
        <div className="flex flex-col gap-1 rounded-[16px] border border-hairline bg-surface pt-3 pr-3 pb-2 pl-4 shadow-(--shadow-md) focus-within:border-hairline-strong/30">
          <textarea
            dir="auto"
            autoFocus
            value={text}
            rows={1}
            placeholder="Ask about this step…"
            className="block min-h-[24px] w-full resize-none bg-transparent text-ink outline-none placeholder:text-muted-soft [field-sizing:content]"
            onChange={e => update(e.target.value)}
            onKeyDown={e => {
              if (isSubmitEnter(e)) {
                e.preventDefault();
                submit();
              }

              if (e.key === 'Escape') setOpen(false);
            }}
          />
          <div className="flex items-center gap-1.5">
            <span className="type-caption text-muted-soft">
              {enterSubmits && '↵ to ask · Esc to close'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="ml-auto rounded-full text-muted-ink"
              onClick={() => setOpen(false)}
            >
              Close
            </Button>
            <Button
              size="sm"
              className="rounded-full px-3.5"
              disabled={!text.trim()}
              onClick={submit}
            >
              Ask
            </Button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          className="flex w-fit cursor-pointer items-center gap-1.5 rounded-full px-1 text-[13px] text-muted-ink transition-colors hover:text-ink"
          onClick={() => setOpen(true)}
        >
          <SparklesIcon size={13} />
          Ask about this step
        </button>
      )}
    </div>
  );
}
