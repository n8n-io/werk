import {workspaceBoardStages} from '@n8n-werk/protocol/host-api/board';
import type {ThreadSummary, Workspace} from '@n8n-werk/protocol/host-api/types';
import {useState} from 'react';

import {
  ComposerTab,
  TAB_ACTION,
  TAB_ACTION_OUTLINE,
  TAB_ACTION_PRIMARY,
} from '@/components/composer-tab';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {cn} from '@/lib/utils';

import {cardStatus, routeOf} from './card-status';
import {FlowDecision} from './flow-decision';
import {HandBackDialog} from './hand-back';

const DOT = {
  good: 'bg-success-ink',
  warn: 'bg-warning-ink',
  bad: 'bg-danger',
  quiet: 'bg-muted-soft',
} as const;

/**
 * Where the open thread stands on its board, above its composer: what it's doing, what it asks, and the way to take it
 * over and hand it back. Only for a card a flow tracks, until it's done.
 */
export function TaskBar({
  thread,
  project,
  onOpenThread,
}: {
  thread: ThreadSummary;
  project: Workspace;
  onOpenThread: (threadId: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<'review' | 'hand-back' | null>(null);
  const {board} = thread;
  const flow = board?.flow;
  if (!board || !flow) return null;

  const stages = workspaceBoardStages(project.board);
  const {name: stage} = routeOf(flow, board.stageId, stages);
  const status = cardStatus(thread);
  const {now, itemId, revision} = flow;

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);

    try {
      await action();
    } catch (err) {
      setError(ipcErrorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const action = (label: string, onClick: () => void, primary = false) => (
    <button
      type="button"
      disabled={busy}
      onClick={onClick}
      className={cn(
        TAB_ACTION,
        primary ? TAB_ACTION_PRIMARY : TAB_ACTION_OUTLINE,
      )}
    >
      {label}
    </button>
  );

  return (
    <>
      {board.status !== 'done' && (
        <ComposerTab data-task-bar>
          <div className="flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 py-1 pr-2 pl-4">
            <span
              className={cn(
                'size-1.5 shrink-0 rounded-full',
                DOT[status.tone],
                status.live && 'animate-pulse',
              )}
            />
            <span className="min-w-0 flex-1">
              <span className="font-medium">{stage}</span>
              <span className="text-muted-ink">
                {' · '}
                {flow.yours
                  ? 'You’re working on this. Nothing moves until you hand it back.'
                  : (now?.text ?? status.label)}
              </span>
              {error && (
                <span role="alert" className="block text-danger">
                  {error}
                </span>
              )}
            </span>
            {flow.yours ? (
              action('Hand back…', () => setOpen('hand-back'), true)
            ) : (
              <>
                {board.status === 'waiting' &&
                  action('Review', () => setOpen('review'), true)}
                {now?.state === 'stopped' &&
                  action(
                    now.canSkipReview ? 'Ask again' : 'Continue',
                    () => void run(() => host.retryFlowItem({itemId})),
                  )}
                {now?.canSkipReview &&
                  action(
                    'Go on without it',
                    () =>
                      void run(() =>
                        host.skipFlowReview({
                          itemId,
                          expectedRevision: revision,
                        }),
                      ),
                  )}
                {action(
                  'Work on it myself',
                  () => void run(() => host.takeOverFlowItem({itemId})),
                )}
              </>
            )}
          </div>
        </ComposerTab>
      )}

      {open === 'hand-back' && flow.yours && (
        <HandBackDialog
          flow={flow}
          stageId={board.stageId}
          stages={stages}
          onClose={() => setOpen(null)}
        />
      )}
      {/* Stays after the last approval, which ends the card: it goes on to show what the evaluator said. */}
      {open === 'review' && (
        <FlowDecision
          itemId={itemId}
          revision={revision}
          onClose={() => setOpen(null)}
          onOpenThread={onOpenThread}
        />
      )}
    </>
  );
}
