import type {
  FlowCardState,
  FlowStanding,
} from '@n8n-werk/protocol/host-api/flows';
import {CircleAlertIcon, PauseIcon} from 'lucide-react';

import {Button} from '@/components/ui/button';

const clock = new Intl.DateTimeFormat(undefined, {
  weekday: 'short',
  hour: 'numeric',
  minute: '2-digit',
});

const NOTE_BUTTON = '-my-0.5 h-5 px-1.5 text-[11px]';

/** What a tracked card adds to the usual ones: what it waits for, or why it stands still and how to get it going. */
export function FlowCardNotes({
  flow,
  projectPaused,
  busy,
  onRetry,
  onSkipReview,
  onResume,
  onOpenThread,
}: {
  flow: FlowCardState;
  projectPaused: boolean;
  busy: boolean;
  onRetry: () => void;
  onSkipReview: () => void;
  onResume: () => void;
  onOpenThread: (threadId: string) => void;
}) {
  const {now} = flow;
  const paused = flow.paused || projectPaused;
  const stopped =
    now?.state === 'stopped' ? (now.text ?? flow.problem) : undefined;

  return (
    <>
      {flow.request?.kind === 'limit' && (
        <p className="rounded-[8px] bg-warning-ink/10 px-2 py-1.5 text-[11.5px] leading-snug text-warning-ink">
          This went back and forth too many times. Say where it goes next.
        </p>
      )}

      {stopped && (
        <div className="flex flex-col gap-1.5 rounded-[8px] bg-danger/8 px-2 py-1.5 text-[11.5px] leading-snug text-danger">
          <p className="flex items-start gap-1.5">
            <CircleAlertIcon size={12} className="mt-0.5 shrink-0" />
            <span className="min-w-0 flex-1 break-words">{stopped}</span>
          </p>
          <div className="flex flex-wrap justify-end gap-1">
            {now?.canSkipReview && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={NOTE_BUTTON}
                disabled={busy}
                onClick={onSkipReview}
              >
                Go on without it
              </Button>
            )}
            {now?.threadId && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className={NOTE_BUTTON}
                onClick={() => onOpenThread(now.threadId!)}
              >
                See why
              </Button>
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={NOTE_BUTTON}
              disabled={busy}
              onClick={onRetry}
            >
              {now?.canSkipReview ? 'Ask again' : 'Continue'}
            </Button>
          </div>
        </div>
      )}

      {now?.text && now.state !== 'stopped' && (
        <StandingLine now={now} onOpenThread={onOpenThread} />
      )}

      {paused && (
        <div className="flex items-center gap-1.5 rounded-[8px] bg-surface px-2 py-1 text-[11.5px] text-muted-ink">
          <PauseIcon size={11} className="shrink-0" />
          <span className="min-w-0 flex-1">
            {flow.paused ? 'Paused' : 'Paused with the board'}
          </span>
          {flow.paused && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className={NOTE_BUTTON}
              disabled={busy}
              onClick={onResume}
            >
              Resume
            </Button>
          )}
        </div>
      )}
    </>
  );
}

/** Who or what a card waits for, leading to that conversation when it isn't the card's own. */
function StandingLine({
  now,
  onOpenThread,
}: {
  now: FlowStanding;
  onOpenThread: (threadId: string) => void;
}) {
  const {threadId} = now;
  const text = now.at ? `${now.text} Next: ${clock.format(now.at)}.` : now.text;
  if (!threadId)
    return (
      <p className="px-0.5 text-[11.5px] leading-snug text-muted-ink">{text}</p>
    );

  return (
    <button
      type="button"
      onClick={() => onOpenThread(threadId)}
      className="rounded-[7px] bg-surface px-2 py-1 text-left text-[11.5px] leading-snug text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
    >
      {text}
    </button>
  );
}
