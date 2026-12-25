import type {FlowCardState} from '@n8n-werk/protocol/host-api/flows';
import {CircleAlertIcon, PauseIcon} from 'lucide-react';

import {Button} from '@/components/ui/button';

/** What a tracked card adds to the usual ones: which attempt it's on, and why it isn't moving when it isn't. */
export function FlowCardNotes({
  flow,
  projectPaused,
  busy,
  onRetry,
  onResume,
}: {
  flow: FlowCardState;
  projectPaused: boolean;
  busy: boolean;
  onRetry: () => void;
  onResume: () => void;
}) {
  const paused = flow.paused || projectPaused;

  return (
    <>
      {flow.request?.kind === 'limit' && (
        <p className="rounded-[8px] bg-warning-ink/10 px-2 py-1.5 text-[11.5px] leading-snug text-warning-ink">
          This went back and forth too many times. Say where it goes next.
        </p>
      )}

      {flow.problem && (
        <div className="flex items-start gap-1.5 rounded-[8px] bg-danger/8 px-2 py-1.5 text-[11.5px] leading-snug text-danger">
          <CircleAlertIcon size={12} className="mt-0.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{flow.problem}</span>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-my-0.5 h-5 px-1.5 text-[11px]"
            disabled={busy}
            onClick={onRetry}
          >
            Retry
          </Button>
        </div>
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
              className="-my-0.5 h-5 px-1.5 text-[11px]"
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
