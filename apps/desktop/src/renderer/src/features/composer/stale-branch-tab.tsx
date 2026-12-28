import type {Placement} from '@n8n-werk/protocol/host-api/types';
import {
  AlertCircleIcon,
  ArrowDownToLineIcon,
  CheckIcon,
  LoaderIcon,
  RepeatIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useLayoutEffect, useRef, useState} from 'react';

import {
  ComposerTab,
  TAB_ICON_ACTION_LAST,
  TabIconAction,
} from '@/components/composer-tab';
import {host} from '@/lib/host';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {
  activePullError,
  autoPullNoticeMessage,
  blockedPullTooltip,
  deriveStaleBranchView,
  pullActionLabel,
  type PullErrorRecord,
  shouldShowStaleBranchTab,
  SNOOZE_MS,
  type StaleBranchStatus,
} from './stale-branch-logic';

const CONFIRM_HOLD_MS = 1500;
const EXIT_ANIM_MS = 260;
const SNOOZE_STORAGE_KEY = 'n8n-werk:stale-branch-snooze';

interface BannerFeedback {
  key: string;
  kind: 'done' | 'auto-pull-enabled';
  exiting: boolean;
}

function readSnoozes(): Record<string, number> {
  try {
    const raw =
      localStorage.getItem(SNOOZE_STORAGE_KEY) ??
      (() => {
        const legacy = localStorage.getItem('n8n-loop:stale-branch-snooze');

        if (legacy !== null) {
          localStorage.setItem(SNOOZE_STORAGE_KEY, legacy);
          localStorage.removeItem('n8n-loop:stale-branch-snooze');
        }

        return legacy;
      })();

    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {};
    }

    const now = Date.now();
    const out: Record<string, number> = {};

    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > now) out[k] = v;
    }

    return out;
  } catch {
    return {};
  }
}

function snoozeKey(key: string): Record<string, number> {
  const now = Date.now();
  const next: Record<string, number> = {};

  for (const [k, until] of Object.entries(readSnoozes())) {
    if (until > now) next[k] = until;
  }

  next[key] = now + SNOOZE_MS;

  try {
    localStorage.setItem(SNOOZE_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage errors (e.g. private mode / quota).
  }

  return next;
}

function StaleBranchIcon({
  pulling,
  hasError,
}: {
  pulling: boolean;
  hasError: boolean;
}) {
  if (pulling) {
    return (
      <LoaderIcon size={12} className="shrink-0 animate-spin text-muted-ink" />
    );
  }

  if (hasError) {
    return <AlertCircleIcon size={12} className="shrink-0 text-danger" />;
  }

  return <ArrowDownToLineIcon size={12} className="shrink-0 text-muted-ink" />;
}

function StaleBranchSummary({
  branch,
  behind,
  age,
  blockedNote,
  autoPullNote,
  pulling,
  error,
}: {
  branch: string;
  behind: number;
  age: string | null;
  blockedNote: string | null;
  autoPullNote: string | null;
  pulling: boolean;
  error: string | null;
}) {
  if (pulling) {
    return (
      <span className="truncate">
        Pulling <span className="font-medium text-ink">{branch}</span>…
      </span>
    );
  }

  if (error) {
    return (
      <span className="truncate text-danger" title={error}>
        {error}
      </span>
    );
  }

  return (
    <span className="truncate">
      <span className="font-medium text-ink">{branch}</span> is {behind}{' '}
      {behind === 1 ? 'commit' : 'commits'} behind
      {age && <span className="text-muted-soft"> · {age}</span>}
      {blockedNote ? (
        <span className="text-attention-ink"> · {blockedNote}</span>
      ) : (
        autoPullNote && (
          <span className="text-muted-soft"> · {autoPullNote}</span>
        )
      )}
    </span>
  );
}

function StaleBranchFeedback({
  branch,
  feedback,
}: {
  branch: string;
  feedback: BannerFeedback;
}) {
  return (
    <ComposerTab
      className={cn(
        'transition-[transform,opacity] duration-[260ms] ease-out',
        feedback.exiting && 'pointer-events-none translate-y-4 opacity-0',
      )}
    >
      <div className="flex min-h-8 items-center gap-1.5 py-1 pr-2 pl-4 text-muted-ink">
        <CheckIcon size={12} className="shrink-0 text-ink" />
        <span className="truncate">
          {feedback.kind === 'done' ? (
            <>
              <span className="font-medium text-ink">{branch}</span> is up to
              date with origin/{branch}.
            </>
          ) : (
            <>
              <span className="font-medium text-ink">Auto-pull enabled</span>
              <span className="text-muted-soft">
                {' '}
                · will pull once this thread finishes
              </span>
            </>
          )}
        </span>
      </div>
    </ComposerTab>
  );
}

/**
 * Shown above the composer when Local is on the repository's default branch and behind `origin/<default>`.
 * Runs a throttled read-only fetch on mount and window focus (and fast-forwards when auto-pull is on, clean and idle).
 */
export function StaleBranchTab({
  workspaceId,
  placement,
  status,
  busy = false,
  pullQueued = false,
  integration = null,
  autoPull,
  onAutoPull,
  onRefresh,
}: {
  workspaceId: string | null;
  placement: Placement;
  status: StaleBranchStatus | null;
  busy?: boolean;
  pullQueued?: boolean;
  /** The merge or rebase in progress in the checkout, from its conflicts, so Pull waits until it's finished. */
  integration?: 'merge' | 'rebase' | null;
  autoPull: boolean;
  onAutoPull: (on: boolean) => Promise<void>;
  onRefresh?: () => void;
}): React.JSX.Element | null {
  const key = workspaceId ? `${placement}:${workspaceId}` : null;
  const [pullingKey, setPullingKey] = useState<string | null>(null);
  const [enablingKey, setEnablingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<BannerFeedback | null>(null);
  const [errorState, setErrorState] = useState<PullErrorRecord | null>(null);

  const [snoozes, setSnoozes] = useState<Record<string, number>>(readSnoozes);
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

  const refreshRef = useRef(onRefresh);
  useLayoutEffect(() => {
    refreshRef.current = onRefresh;
  });

  const clearFeedbackTimers = () => {
    for (const t of timersRef.current) clearTimeout(t);
    timersRef.current = [];
  };

  useEffect(() => () => clearFeedbackTimers(), []);

  const showTransientFeedback = (
    targetKey: string,
    kind: BannerFeedback['kind'],
  ) => {
    clearFeedbackTimers();
    setFeedback({key: targetKey, kind, exiting: false});

    const exitTimer = setTimeout(() => {
      setFeedback(curr =>
        curr && curr.key === targetKey ? {...curr, exiting: true} : curr,
      );
    }, CONFIRM_HOLD_MS);

    const hideTimer = setTimeout(() => {
      setFeedback(curr => (curr && curr.key === targetKey ? null : curr));
    }, CONFIRM_HOLD_MS + EXIT_ANIM_MS);

    timersRef.current = [exitTimer, hideTimer];
  };

  // Throttled read-only fetch on project open and window focus; refreshes status when remote moved or auto-pulled.
  useEffect(() => {
    if (!workspaceId) return;
    let live = true;

    const check = () => {
      setSnoozes(readSnoozes());
      void host
        .checkDefaultBranch(workspaceId, placement)
        .then(res => {
          if (live && (res.fetched || res.pulled)) refreshRef.current?.();
        })
        .catch(() => undefined);
    };

    check();
    window.addEventListener('focus', check);

    return () => {
      live = false;
      window.removeEventListener('focus', check);
    };
  }, [workspaceId, placement]);

  const view = deriveStaleBranchView(status, autoPull, integration);
  const {branch, onDefault, behind, dirty, diverged, blocked} = view;

  // When a running thread finishes while auto-pull is on and the checkout is clean, fast-forward right away.
  const prevBusyRef = useRef(busy);
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = busy;

    if (
      !wasBusy ||
      busy ||
      !workspaceId ||
      !autoPull ||
      behind <= 0 ||
      dirty ||
      diverged ||
      pullQueued
    ) {
      return;
    }

    let live = true;
    void host
      .checkDefaultBranch(workspaceId, placement, true)
      .then(res => {
        if (live && (res.fetched || res.pulled)) refreshRef.current?.();
      })
      .catch(() => undefined);

    return () => {
      live = false;
    };
  }, [
    busy,
    workspaceId,
    placement,
    autoPull,
    behind,
    dirty,
    diverged,
    pullQueued,
  ]);

  const pulling = key !== null && pullingKey === key;
  const enabling = key !== null && enablingKey === key;
  const activeFeedback =
    key !== null && feedback?.key === key ? feedback : null;

  const error = activePullError(errorState, {key, branch, onDefault, behind});
  const snoozed = key !== null && key in snoozes;

  if (
    !shouldShowStaleBranchTab({
      workspaceId,
      key,
      branch,
      onDefault,
      behind,
      snoozed,
      pullQueued,
      autoPull,
      busy,
      dirty,
      diverged,
      hasActiveFeedback: activeFeedback !== null,
      hasError: error !== null,
    }) ||
    !workspaceId ||
    !key ||
    !branch
  ) {
    return null;
  }

  if (activeFeedback) {
    return <StaleBranchFeedback branch={branch} feedback={activeFeedback} />;
  }

  const pull = async () => {
    if (pulling || blocked) return;
    setPullingKey(key);
    setErrorState(null);

    try {
      const res = await host.pullCurrent(workspaceId, placement);
      refreshRef.current?.();

      if (res.queued) return;

      if (res.conflicts.length > 0) {
        setErrorState({key, branch, behind, message: res.message});

        return;
      }

      if (res.warnings.length > 0) {
        setErrorState({
          key,
          branch,
          behind,
          message: res.warnings[0] ?? res.message,
        });

        return;
      }

      showTransientFeedback(key, 'done');
    } catch (err) {
      setErrorState({
        key,
        branch,
        behind,
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setPullingKey(curr => (curr === key ? null : curr));
    }
  };

  const enableAutoPull = () => {
    if (pulling || enabling) return;
    setEnablingKey(key);
    setErrorState(null);

    if (busy && !dirty && !diverged) {
      showTransientFeedback(key, 'auto-pull-enabled');
    }

    void onAutoPull(true)
      .then(async () => {
        notify(autoPullNoticeMessage(branch, busy, dirty, diverged));
        if (busy || dirty || diverged) return;
        setPullingKey(key);

        try {
          const res = await host.checkDefaultBranch(
            workspaceId,
            placement,
            true,
          );

          if (res.fetched || res.pulled) refreshRef.current?.();
          if (res.pulled) showTransientFeedback(key, 'done');
        } finally {
          setPullingKey(curr => (curr === key ? null : curr));
        }
      })
      .catch(err => {
        clearFeedbackTimers();
        setFeedback(null);
        setErrorState({
          key,
          branch,
          behind,
          message: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        setEnablingKey(curr => (curr === key ? null : curr));
      });
  };

  const pullLabel = pullActionLabel({
    branch,
    behind,
    pulling,
    hasError: error !== null,
  });

  return (
    <ComposerTab>
      <div className="flex min-h-8 items-center gap-1.5 py-1 pr-2 pl-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-muted-ink">
          <StaleBranchIcon pulling={pulling} hasError={error !== null} />
          <StaleBranchSummary
            branch={branch}
            behind={behind}
            age={view.age}
            blockedNote={view.blockedNote}
            autoPullNote={view.autoPullNote}
            pulling={pulling}
            error={error}
          />
        </div>

        {!autoPull && (
          <TabIconAction
            label={`Enable auto-pull: automatically fast-forward ${branch} when clean and idle`}
            disabled={pulling || enabling}
            onClick={enableAutoPull}
          >
            {enabling ? (
              <LoaderIcon size={13} className="animate-spin" />
            ) : (
              <RepeatIcon size={13} />
            )}
          </TabIconAction>
        )}

        <TabIconAction
          label="Snooze for 48 hours"
          disabled={pulling}
          onClick={() => {
            setErrorState(null);
            setSnoozes(snoozeKey(key));
          }}
        >
          <XIcon size={13} />
        </TabIconAction>

        <TabIconAction
          label={blocked ? 'Pull' : pullLabel}
          tooltip={blocked ? blockedPullTooltip(integration) : pullLabel}
          disabled={blocked || pulling}
          className={cn('text-ink', TAB_ICON_ACTION_LAST)}
          onClick={() => void pull()}
        >
          {pulling ? (
            <LoaderIcon size={13} className="animate-spin" />
          ) : (
            <>
              <ArrowDownToLineIcon size={13} />
              {behind > 0 && (
                <span className="font-mono text-[11px] tabular-nums">
                  {behind}
                </span>
              )}
            </>
          )}
        </TabIconAction>
      </div>
    </ComposerTab>
  );
}
