import type {
  ConflictState,
  ThreadSummary,
} from '@n8n-werk/protocol/host-api/types';
import {
  ArrowUpRightIcon,
  CheckIcon,
  EyeIcon,
  GitMergeIcon,
  LoaderIcon,
  SparklesIcon,
  SquareIcon,
} from 'lucide-react';
import type {JSX, ReactNode} from 'react';

import {
  TAB_ICON_ACTION_DANGER,
  TAB_ICON_ACTION_LAST,
  TabIconAction,
} from '@/components/composer-tab';
import {cn} from '@/lib/utils';

import {ComposerDock} from './composer';

function operationKind(state: ConflictState): 'merge' | 'rebase' | null {
  const ops = new Set(
    state.checkouts.map(c => c.operation).filter(op => op !== null),
  );

  if (ops.size === 1) return ops.values().next().value ?? null;

  return null;
}

function operationText(state: ConflictState): string | null {
  const ops = new Set(
    state.checkouts.map(c => c.operation).filter(op => op !== null),
  );

  if (ops.size === 0) return null;
  if (ops.size === 1) return ops.values().next().value ?? null;

  return 'merge/rebase';
}

function readySubject(op: 'merge' | 'rebase' | null): string {
  if (op === 'rebase') return 'Rebase';
  if (op === 'merge') return 'Merge';

  return 'Merge or rebase';
}

function finishActionLabel(op: 'merge' | 'rebase' | null): string {
  if (op === 'rebase') return 'Finish rebase';
  if (op === 'merge') return 'Finish merge';

  return 'Finish';
}

export type ConflictActiveThread = Pick<
  ThreadSummary,
  'id' | 'title' | 'status'
>;

function gateDetail(
  running: boolean,
  resolving: boolean,
  otherThread: ConflictActiveThread | null,
  count: number,
  op: 'merge' | 'rebase' | null,
): string {
  if (running && resolving) {
    return 'The agent is resolving these conflicts. Wait for it to finish or stop it to resolve manually.';
  }

  if (running) {
    return 'The agent is working in this checkout. Wait for it to finish or stop it to resolve manually.';
  }

  if (otherThread) {
    const name = otherThread.title.trim() || 'Another thread';

    if (otherThread.status === 'waiting') {
      return `"${name}" is waiting for your input in this checkout. Open it to continue or stop it.`;
    }

    return `"${name}" is actively working in this checkout. Wait for it to finish or open it to check progress.`;
  }

  if (count > 0) return 'Resolve conflicts before sending another message.';

  if (op) return `Finish or abort the ${op} before sending another message.`;

  return 'Finish or abort before sending another message.';
}

function ConflictGateHeading({
  running,
  resolving,
  count,
  op,
  opText,
}: {
  running: boolean;
  resolving: boolean;
  count: number;
  op: 'merge' | 'rebase' | null;
  opText: string | null;
}): JSX.Element {
  if (running && resolving) {
    return (
      <>
        {count > 0 ? 'Resolving conflicts' : `Finishing ${op ?? 'integration'}`}
        {count > 0 && (
          <span className="font-normal text-muted-soft">
            {' '}
            · {count} {count === 1 ? 'file' : 'files'} left
          </span>
        )}
      </>
    );
  }

  if (count > 0) {
    return (
      <>
        {count} {count === 1 ? 'file' : 'files'} {count === 1 ? 'has' : 'have'}{' '}
        conflicts
        {opText && (
          <span className="font-normal text-muted-soft">
            {' '}
            · {opText} paused
          </span>
        )}
      </>
    );
  }

  return <>{readySubject(op)} ready to finish</>;
}

function ConflictGateActions({
  running,
  otherThread,
  count,
  op,
  disabled,
  onResolve,
  onAskAgent,
  onStop,
  onOpenOtherThread,
}: {
  running: boolean;
  otherThread: ConflictActiveThread | null;
  count: number;
  op: 'merge' | 'rebase' | null;
  disabled?: boolean;
  onResolve: () => void;
  onAskAgent?: () => void;
  onStop: () => void;
  onOpenOtherThread?: (id: string) => void;
}): JSX.Element {
  if (running) {
    return (
      <>
        <TabIconAction
          label={count > 0 ? 'View conflicts' : 'View'}
          onClick={onResolve}
        >
          <EyeIcon size={13} />
        </TabIconAction>
        <TabIconAction
          label="Stop"
          className={cn(TAB_ICON_ACTION_LAST, TAB_ICON_ACTION_DANGER)}
          onClick={onStop}
        >
          <SquareIcon size={11} />
        </TabIconAction>
      </>
    );
  }

  if (otherThread) {
    return (
      <>
        <TabIconAction
          label={count > 0 ? 'View conflicts' : 'View'}
          className={cn(!onOpenOtherThread && TAB_ICON_ACTION_LAST)}
          onClick={onResolve}
        >
          <EyeIcon size={13} />
        </TabIconAction>
        {onOpenOtherThread && (
          <TabIconAction
            label="Open thread"
            className={cn('text-ink', TAB_ICON_ACTION_LAST)}
            onClick={() => onOpenOtherThread(otherThread.id)}
          >
            <ArrowUpRightIcon size={13} />
          </TabIconAction>
        )}
      </>
    );
  }

  return (
    <>
      {count > 0 && onAskAgent && (
        <TabIconAction
          label="Ask agent to resolve conflicts"
          disabled={disabled}
          onClick={onAskAgent}
        >
          <SparklesIcon size={13} />
        </TabIconAction>
      )}
      <TabIconAction
        label={count > 0 ? 'Resolve conflicts' : finishActionLabel(op)}
        className={cn('text-ink', TAB_ICON_ACTION_LAST)}
        onClick={onResolve}
      >
        {count > 0 ? (
          <>
            <GitMergeIcon size={13} />
            <span className="font-mono text-[11px] tabular-nums">{count}</span>
          </>
        ) : (
          <CheckIcon size={13} />
        )}
      </TabIconAction>
    </>
  );
}

/**
 * Replaces the composer while the active checkout has merge/rebase conflicts or an unfinished integration, so the
 * thread pushes the user to resolve conflicts instead of sending more messages.
 */
export function ConflictGate({
  state,
  count,
  running,
  resolving = false,
  otherThread = null,
  disabled,
  docked = true,
  above,
  below,
  onResolve,
  onAskAgent,
  onStop,
  onOpenOtherThread,
}: {
  state: ConflictState;
  count: number;
  running: boolean;
  /** True when the current thread's active turn was started specifically to resolve conflicts. */
  resolving?: boolean;
  /** Another thread currently running or waiting in the same checkout. */
  otherThread?: ConflictActiveThread | null;
  disabled?: boolean;
  docked?: boolean;
  above?: ReactNode;
  below?: ReactNode;
  onResolve: () => void;
  onAskAgent?: () => void;
  onStop: () => void;
  onOpenOtherThread?: (id: string) => void;
}): JSX.Element {
  const op = operationKind(state);
  const opText = operationText(state);
  const Stack = docked ? ComposerDock : 'div';
  const showSpinner =
    running || (otherThread !== null && otherThread.status === 'running');

  return (
    <Stack {...(docked ? {bot: false} : {className: 'flex flex-col gap-2.5'})}>
      {above}
      <div
        role="alert"
        data-conflict-gate
        className="relative flex items-center justify-between gap-3 rounded-[16px] border border-hairline bg-surface py-3.5 pr-2 pl-4 shadow-(--shadow-md) max-md:py-3 max-md:pr-2 max-md:pl-3.5"
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          {showSpinner ? (
            <LoaderIcon
              size={15}
              className="mt-0.5 shrink-0 animate-spin text-attention-ink"
            />
          ) : (
            <GitMergeIcon
              size={15}
              className="mt-0.5 shrink-0 text-attention-ink"
            />
          )}
          <div className="min-w-0 flex-1">
            <p className="type-small font-medium text-ink">
              <ConflictGateHeading
                running={running}
                resolving={resolving}
                count={count}
                op={op}
                opText={opText}
              />
            </p>
            <p className="mt-0.5 type-caption text-muted-ink">
              {gateDetail(running, resolving, otherThread, count, op)}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <ConflictGateActions
            running={running}
            otherThread={otherThread}
            count={count}
            op={op}
            disabled={disabled}
            onResolve={onResolve}
            onAskAgent={onAskAgent}
            onStop={onStop}
            onOpenOtherThread={onOpenOtherThread}
          />
        </div>
      </div>
      {below}
    </Stack>
  );
}
