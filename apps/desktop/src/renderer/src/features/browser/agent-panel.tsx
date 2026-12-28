import {
  CheckCircle2Icon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MessageSquareIcon,
  XIcon,
} from 'lucide-react';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {type Answer, QuestionCard} from '@/features/transcript';
import {cn} from '@/lib/utils';

import type {AgentAsk} from './agent-ask';

const NOTE =
  'flex items-center gap-2 rounded-(--radius-card) border border-hairline-soft bg-surface px-3 py-2 shadow-(--shadow-md)';

/**
 * Sits under the browser's page: the agent's questions, to answer without leaving the page, or a one-line note that
 * it's waiting on an approval or done with the browser.
 */
export function AgentPanel({
  ask,
  onAnswer,
  onOpenChat,
  onDismiss,
}: {
  ask: AgentAsk;
  onAnswer: Answer;
  onOpenChat: () => void;
  onDismiss: () => void;
}) {
  const [selected, setSelected] = useState<{id: string; index: number} | null>(
    null,
  );

  if (ask.kind === 'question') {
    const total = ask.questions.length;
    if (total === 0) return null;

    const found = selected
      ? ask.questions.findIndex(item => item.id === selected.id)
      : -1;

    let index = 0;

    if (found >= 0) {
      index = found;
    } else if (selected) {
      index = Math.min(selected.index, total - 1);
    }

    const prev = index > 0 ? ask.questions[index - 1] : undefined;
    const next = index < total - 1 ? ask.questions[index + 1] : undefined;

    return (
      <section
        data-agent-panel="question"
        aria-label="The agent's questions"
        className="flex max-h-[50%] min-h-0 shrink-0 flex-col gap-1.5"
      >
        {total > 1 && (
          <div className="flex shrink-0 items-center justify-between px-1">
            <span
              aria-live="polite"
              className="type-caption text-muted-ink tabular-nums"
            >
              Request {index + 1} of {total}
            </span>
            <div className="flex items-center gap-0.5">
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Previous request"
                disabled={!prev}
                onClick={() => {
                  if (prev) setSelected({id: prev.id, index: index - 1});
                }}
                className="text-muted-ink hover:text-ink"
              >
                <ChevronLeftIcon size={14} />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Next request"
                disabled={!next}
                onClick={() => {
                  if (next) setSelected({id: next.id, index: index + 1});
                }}
                className="text-muted-ink hover:text-ink"
              >
                <ChevronRightIcon size={14} />
              </Button>
            </div>
          </div>
        )}
        {ask.questions.map((item, i) => (
          <div
            key={item.id}
            className={cn(
              i === index ? 'flex min-h-0 flex-1 flex-col' : 'hidden',
            )}
          >
            <QuestionCard item={item} onAnswer={onAnswer} />
          </div>
        ))}
      </section>
    );
  }

  let label = 'The agent is waiting for your approval in the chat';

  if (ask.kind === 'done') {
    label = 'The agent is done with the browser';
  } else if (ask.hasRelayed) {
    label = 'Approvals are waiting in the chat';
  } else if (ask.count > 1) {
    label = `The agent is waiting for ${ask.count} approvals in the chat`;
  }

  return (
    <div data-agent-panel="note" role="status" className={NOTE}>
      {ask.kind === 'done' ? (
        <CheckCircle2Icon size={14} className="shrink-0 text-success-ink" />
      ) : (
        <MessageSquareIcon size={14} className="shrink-0 text-attention-ink" />
      )}
      <span
        aria-live="polite"
        className="min-w-0 flex-1 truncate type-small text-ink"
      >
        {label}
      </span>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        onClick={onOpenChat}
        className="text-muted-ink hover:text-ink"
      >
        Open chat
      </Button>
      {ask.kind === 'done' && (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Dismiss"
          onClick={onDismiss}
          className="text-muted-ink hover:text-ink"
        >
          <XIcon size={14} />
        </Button>
      )}
    </div>
  );
}
