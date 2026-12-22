import type {MessageIntent} from '@n8n-werk/protocol';
import type {Place} from '@n8n-werk/protocol/host-api/inputs';
import type {
  BranchLog,
  BranchPr,
  DiffScope,
  FileDiff,
  ThreadSummary,
} from '@n8n-werk/protocol/host-api/types';
import {
  ArrowLeftIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  XIcon,
} from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  useLayoutEffect,
} from 'react';
import {flushSync} from 'react-dom';

import {Button} from '@/components/ui/button';
import {useChecks} from '@/features/checks/use-checks';
import {commentsMessage} from '@/features/comments/thread-comments';
import {PrStateIcon} from '@/features/sidebar/pr-mark';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {anchor} from './anchors';
import {ChangesPage, ERROR_BANNER} from './changes-page';
import {CompareBase} from './commit-timeline';
import type {FileChange} from './file-changes';
import type {ReviewMode} from './guide-view';
import {formatReview, type ReviewComment} from './review';
import {SourceControlPrTab} from './source-control-pr';
import type {LoadedDiff} from './use-file-diffs';
import type {GitActions} from './use-git-state';
import {type ReviewApi, type ReviewStore, useReview} from './use-review';

/** Which pull request checkout to inspect in the PR diff viewer. */
export interface PrTarget {
  place: Place;
  pr: BranchPr;
  branch: string;
}

const MAX_CONCURRENT_DIFFS = 6;
const EMPTY_DIFFS = new Map<string, LoadedDiff>();

/** No-op git actions for viewing a PR's committed diff without triggering an extra git status poll. */
const READ_ONLY_GIT: GitActions = {
  state: null,
  loading: false,
  busy: null,
  error: null,
  clearError: () => {},
  warnShared: false,
  commit: async () => false,
  sharedChanges: async () => [],
  stageForAgent: async () => null,
  push: async () => {},
  pull: async () => false,
  discard: async () => null,
  stage: async () => false,
  unstage: async () => false,
  commitStaged: async () => false,
  refresh: async () => false,
  version: 0,
  indexVersion: 0,
};

function placeId(place: Place): string {
  return `${place.projectId}:${place.worktreeId ?? ''}:${place.placement ?? 'local'}`;
}

/** Picks the thread most relevant to this worktree: the active one if it lives there, else the most recent live thread. */
function findWorktreeThread(
  threads: ThreadSummary[],
  place: Place,
  activeThreadId: string | null,
): ThreadSummary | null {
  const matches = threads.filter(
    t =>
      !t.archivedAt &&
      t.projectId === place.projectId &&
      t.worktreeId === place.worktreeId &&
      (t.placement ?? 'local') === (place.placement ?? 'local'),
  );

  if (matches.length === 0) return null;

  if (activeThreadId) {
    const active = matches.find(t => t.id === activeThreadId);
    if (active) return active;
  }

  return [...matches].sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null;
}

/**
 * GitHub names a PR's base bare (`release`). Compares against `origin/release` when the checkout has it, as the host
 * does for the default branch, so a missing or stale local branch doesn't change the diff.
 */
function useRemoteBase(
  place: Place,
  name: string | null,
): {base: string | null; ready: boolean} {
  const needsLookup = name !== null && !name.startsWith('origin/');
  const key = `${placeId(place)}\0${name ?? ''}`;
  const [resolved, setResolved] = useState<{key: string; base: string | null}>({
    key: '',
    base: null,
  });

  useEffect(() => {
    if (name === null || name.startsWith('origin/')) return;
    let live = true;
    const remote = `origin/${name}`;

    host
      .listBranches(
        place.projectId,
        name,
        place.placement === 'cloud' ? 'cloud' : 'local',
      )
      .then(
        list => {
          const found = list.some(
            b => b.kind === 'remote' && b.name === remote,
          );

          if (live) setResolved({key, base: found ? remote : name});
        },
        () => {
          if (live) setResolved({key, base: name});
        },
      );

    return () => {
      live = false;
    };
  }, [key, place, name]);

  if (!needsLookup) return {base: name, ready: true};

  return resolved.key === key
    ? {base: resolved.base, ready: true}
    : {base: null, ready: false};
}

function usePrBranchLog(
  place: Place,
  base: string | null,
  reloadKey: number,
  enabled: boolean,
): {log: BranchLog | null; loading: boolean; error: string | null} {
  const key = `${placeId(place)}\0${base ?? ''}\0${reloadKey}\0${enabled}`;
  const [state, setState] = useState<{
    key: string;
    log: BranchLog | null;
    error: string | null;
  }>({key: '', log: null, error: null});

  useEffect(() => {
    if (!enabled) return;
    let live = true;

    host.getBranchLog(place, base ?? undefined).then(
      log => {
        if (live) setState({key, log, error: null});
      },
      err => {
        if (live) {
          setState({
            key,
            log: null,
            error: ipcErrorMessage(err),
          });
        }
      },
    );

    return () => {
      live = false;
    };
  }, [key, place, base, enabled]);

  if (state.key !== key) {
    return {log: null, loading: true, error: null};
  }

  return {log: state.log, loading: false, error: state.error};
}

function useCheckoutBranchDiffs(
  place: Place,
  files: FileChange[],
  base: string | undefined,
  reloadKey: number,
): Map<string, LoadedDiff> {
  const pathsKey = useMemo(
    () => files.map(f => `${f.additions}:${f.deletions}\t${f.path}`).join('\n'),
    [files],
  );

  const key = `${placeId(place)}\0${base ?? ''}\0${reloadKey}\0${pathsKey}`;
  const [entry, setEntry] = useState<{
    key: string;
    diffs: Map<string, LoadedDiff>;
  }>({key: '', diffs: EMPTY_DIFFS});

  useEffect(() => {
    if (files.length === 0) return;
    let live = true;
    const loaded = new Map<string, LoadedDiff>();
    let nextIndex = 0;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;

    const scheduleFlush = () => {
      if (flushTimer !== null) return;
      flushTimer = setTimeout(() => {
        flushTimer = null;
        if (live) setEntry({key, diffs: new Map(loaded)});
      }, 40);
    };

    const loadOne = async (path: string) => {
      try {
        const diff: FileDiff = await host.getFileDiff(
          place,
          path,
          'branch',
          base,
        );

        loaded.set(path, diff);
      } catch (err) {
        loaded.set(path, {error: ipcErrorMessage(err)});
      }

      if (live) scheduleFlush();
    };

    const workers = Array.from(
      {length: Math.min(MAX_CONCURRENT_DIFFS, files.length)},
      async () => {
        while (live && nextIndex < files.length) {
          const file = files[nextIndex++];
          if (file) await loadOne(file.path);
        }
      },
    );

    void Promise.all(workers).then(() => {
      if (!live) return;

      if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
      }

      setEntry({key, diffs: new Map(loaded)});
    });

    return () => {
      live = false;
      if (flushTimer !== null) clearTimeout(flushTimer);
    };
  }, [key, place, files, base]);

  if (files.length === 0) return EMPTY_DIFFS;

  return entry.key === key ? entry.diffs : EMPTY_DIFFS;
}

/**
 * Full-page PR diff viewer paired with a right-hand build status & review panel.
 * Reuses ChangesPage (in branch scope) and SourceControlPrTab against the real Checks API.
 * Works with or without a thread in the PR's worktree.
 */
export function PrDiffView({
  target,
  threads,
  activeThreadId,
  readOnly,
  dock = 'right',
  onClose,
  activeReview,
  onSent,
  renderPanel,
}: {
  target: PrTarget;
  threads: ThreadSummary[];
  activeThreadId: string | null;
  readOnly?: boolean;
  dock?: 'right' | 'bottom';
  onClose: () => void;
  activeReview: ReviewStore;
  onSent: (threadId: string) => void;
  /** Renders the right-hand build status & review panel inside the app's PanelAside frame. */
  renderPanel: (header: ReactNode, content: ReactNode) => ReactNode;
}): ReactNode {
  const {place, pr: initialPr, branch: fallbackBranch} = target;
  // Starts on the PR's base; null afterwards means the user picked the default branch, not "the PR's base".
  const [compareBase, setCompareBase] = useState<string | null>(
    initialPr.baseRefName ?? null,
  );

  const [mode, setMode] = useState<ReviewMode>('files');
  const [reloadKey, setReloadKey] = useState(0);

  // Allow Escape to close the PR viewer when not typing or interacting with a modal/menu.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const el = event.target as HTMLElement | null;

      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.isContentEditable ||
          el.closest('[role="dialog"], [role="menu"], [role="listbox"]'))
      ) {
        return;
      }

      event.preventDefault();
      onClose();
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const checks = useChecks(place, true);
  const checksView = checks.view;
  // The viewer stays on the PR it was opened for: a checkout switched outside the app must not retarget the review.
  const movedToPr =
    checksView?.kind === 'pr' && checksView.pr.number !== initialPr.number
      ? checksView.pr.number
      : null;

  const livePr: BranchPr = useMemo(() => {
    if (checksView?.kind !== 'pr') return initialPr;
    const p = checksView.pr;
    if (p.number !== initialPr.number) return initialPr;

    return {
      ...initialPr,
      number: p.number,
      title: p.title,
      url: p.url,
      state:
        p.state === 'MERGED'
          ? 'merged'
          : p.state === 'CLOSED'
            ? 'closed'
            : p.isDraft
              ? 'draft'
              : 'open',
      baseRefName: p.baseRefName,
    };
  }, [checksView, initialPr]);

  const effectiveBase = compareBase;
  const remoteBase = useRemoteBase(place, effectiveBase);
  const {log, loading, error} = usePrBranchLog(
    place,
    remoteBase.base,
    reloadKey,
    remoteBase.ready,
  );

  const movedToBranch =
    log?.branch && fallbackBranch && log.branch !== fallbackBranch
      ? log.branch
      : null;

  const movedNote =
    movedToPr !== null || movedToBranch !== null
      ? `This checkout is now on ${movedToPr !== null ? `PR #${movedToPr}` : movedToBranch}, not PR #${initialPr.number}. Open it again from the sidebar to review it.`
      : null;

  const blocked = Boolean(readOnly) || movedNote !== null;
  const branchName = log?.branch ?? fallbackBranch;

  const baseLabel =
    log?.base ?? effectiveBase ?? log?.defaultBranch ?? undefined;

  const branchChanges: FileChange[] = useMemo(
    () =>
      (log?.files ?? []).map(f => ({
        path: f.path,
        additions: f.lines?.additions ?? 0,
        deletions: f.lines?.deletions ?? 0,
        hunks: [],
        written: false,
      })),
    [log?.files],
  );

  const diffs = useCheckoutBranchDiffs(
    place,
    branchChanges,
    log?.base ?? remoteBase.base ?? undefined,
    reloadKey,
  );

  // Another thread becoming busy must not redirect an in-progress review.
  const [targetId] = useState(
    () => findWorktreeThread(threads, place, activeThreadId)?.id,
  );

  const thread = threads.find(t => t.id === targetId && !t.archivedAt);
  const [sending, setSending] = useState(false);
  const running = sending || Boolean(thread && thread.status !== 'idle');

  const threadId = thread?.id ?? null;
  const logBase = log?.base;
  const diffScope: DiffScope | undefined = useMemo(
    () => (logBase ? {stage: 'branch' as const, base: logBase} : undefined),
    [logBase],
  );

  const paths = useMemo(() => branchChanges.map(c => c.path), [branchChanges]);

  const review = useReview(threadId, diffs, paths, diffScope, activeReview);
  // useReview ignores updates when a worktree has no thread yet; keep Viewed marks working in memory for this view.
  const [ephemeralViewed, setEphemeralViewed] = useState<Set<string>>(
    () => new Set(),
  );

  // The thread can hold comments on its uncommitted changes or on another comparison: this view shows, sends and
  // clears only the ones on the PR diff it displays.
  const effectiveReview: ReviewApi = useMemo(() => {
    const shown = new Set(paths);
    const inView = (c: ReviewComment) =>
      c.stage === 'branch' && c.base === logBase && shown.has(c.path);

    const update = review.store.update;
    const scoped: ReviewApi = {
      ...review,
      comments: review.comments.filter(inView),
      setComments: next =>
        update(r => ({
          ...r,
          comments: [
            ...r.comments.filter(c => !inView(c)),
            // A comment made here without a comparison (a Guide question turned into a comment) belongs to this one.
            ...next.map(c => ({
              ...c,
              ...(!c.stage &&
                logBase && {stage: 'branch' as const, base: logBase}),
              at: c.at ?? Date.now(),
            })),
          ],
        })),
      clearAll: () =>
        update(r => ({
          ...r,
          comments: r.comments.filter(c => !inView(c)),
          quotes: [],
        })),
    };

    if (threadId) return scoped;

    return {
      ...scoped,
      viewed: ephemeralViewed,
      setViewed: (next: Set<string>) => setEphemeralViewed(new Set(next)),
      toggleViewed: (path: string) =>
        setEphemeralViewed(prev => {
          const next = new Set(prev);
          if (next.has(path)) next.delete(path);
          else next.add(path);

          return next;
        }),
    };
  }, [threadId, review, ephemeralViewed, paths, logBase]);

  const handleSelectComment = useCallback((comment: ReviewComment) => {
    setMode('files');
    requestAnimationFrame(() => {
      document
        .getElementById(anchor(comment.path))
        ?.scrollIntoView({behavior: 'smooth', block: 'start'});
    });
  }, []);

  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const handleAsk = async (
    text: string,
    intent?: MessageIntent,
    sent?: {comments: Set<string>; quotes: Set<string>},
  ) => {
    if (!threadId || blocked || running) return false;
    setSending(true);

    try {
      const accepted = await host.messageThread(threadId, {
        text,
        attachments: [],
        intent,
      });

      if (!accepted) throw new Error('The agent did not accept the message.');
    } catch (err) {
      notify(ipcErrorMessage(err), 'error');
      setSending(false);

      return false;
    }

    if (sent) {
      // Drops only what went out, from the latest review: anything written meanwhile stays.
      const drop = () =>
        review.store.update(r => ({
          ...r,
          comments: r.comments.filter(c => !sent.comments.has(c.id)),
          quotes: r.quotes.filter(q => !sent.quotes.has(q.id)),
        }));

      // Commit the cleared draft before unmount triggers the review save. Once closed, the store saves to the host.
      if (mounted.current) flushSync(drop);
      else drop();
    }

    if (mounted.current) onSent(threadId);

    return true;
  };

  const handleRefresh = () => {
    setReloadKey(k => k + 1);
    void checks.reload();
  };

  const basePicker = log ? (
    <CompareBase
      projectId={place.projectId}
      placement={place.placement === 'cloud' ? 'cloud' : 'local'}
      log={log}
      value={compareBase}
      onChange={setCompareBase}
    />
  ) : undefined;

  const panelHeader = (
    <div className="flex h-full items-center justify-between gap-2 px-3.5">
      <div className="flex min-w-0 items-center gap-2">
        <span className="truncate text-[12px] font-semibold text-ink">
          Build status &amp; review
        </span>
        <span className="shrink-0 font-mono text-[11px] text-muted-soft tabular-nums">
          #{livePr.number}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-6 text-muted-soft hover:text-ink"
          aria-label="Refresh pull request status and diff"
          title="Refresh"
          onClick={handleRefresh}
        >
          <RefreshCwIcon
            size={12}
            className={cn(checks.busy && 'animate-spin')}
          />
        </Button>
      </div>
    </div>
  );

  const panelContent = movedNote ? (
    <div className="min-h-0 flex-1 overflow-y-auto p-3.5">
      <p className="text-[12px] text-muted-ink">{movedNote}</p>
    </div>
  ) : (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <SourceControlPrTab
        place={place}
        threadId={threadId}
        checks={checks}
        branchPr={livePr}
        branch={branchName}
        defaultBase={(
          log?.base ??
          effectiveBase ??
          log?.defaultBranch ??
          ''
        ).replace(/^origin\//, '')}
        basePicker={basePicker}
        aheadCount={log?.upstream?.ahead ?? log?.ahead ?? 0}
        onAskAgent={
          threadId && !running && !blocked ? text => handleAsk(text) : undefined
        }
      />
    </div>
  );

  return (
    <div
      role="region"
      aria-label={`Pull request #${livePr.number}: ${livePr.title}`}
      className={cn(
        'flex min-h-0 min-w-0 flex-1',
        dock === 'bottom' && 'flex-col',
      )}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-surface">
        {/* PR header bar */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-hairline-soft px-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 gap-1 px-2 text-[12px] text-muted-ink hover:text-ink"
              onClick={onClose}
            >
              <ArrowLeftIcon size={13} />
              <span className="hidden sm:inline">Back</span>
            </Button>
            <span
              aria-hidden
              className="h-3.5 w-px shrink-0 bg-hairline-soft"
            />
            <PrStateIcon state={livePr.state} className="size-3.5" />
            <h1 className="min-w-0 truncate text-[13px] font-semibold text-ink">
              {livePr.title}
            </h1>
            <span className="shrink-0 font-mono text-[12px] text-muted-soft tabular-nums">
              #{livePr.number}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <a
              href={livePr.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-(--radius-sm) border border-hairline-soft bg-surface px-2 text-[11px] font-medium text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
            >
              GitHub
              <ExternalLinkIcon size={11} />
            </a>
            <Button
              variant="ghost"
              size="icon-sm"
              className="size-7 shrink-0 text-muted-soft hover:text-ink"
              aria-label="Close pull request diff"
              title="Close (Esc)"
              onClick={onClose}
            >
              <XIcon size={14} />
            </Button>
          </div>
        </header>

        {/* Diff body */}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {movedNote ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center">
              <p className="text-[13px] font-medium text-ink">Branch changed</p>
              <p className="max-w-sm text-[12px] text-muted-soft">
                {movedNote}
              </p>
            </div>
          ) : error ? (
            <div className="p-4">
              <div className={ERROR_BANNER}>{error}</div>
            </div>
          ) : (loading || !remoteBase.ready) && !log ? (
            <div className="flex h-full items-center justify-center p-6 text-[13px] text-muted-soft">
              Loading pull request diff…
            </div>
          ) : branchChanges.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 p-6 text-center">
              <p className="text-[13px] font-medium text-ink">
                No committed diff against {baseLabel ?? 'base'}
              </p>
              <p className="max-w-sm text-[12px] text-muted-soft">
                This branch has no file changes relative to the selected base
                branch. You can still inspect checks and threads on the right.
              </p>
              {basePicker && (
                <div className="mt-1 flex items-center gap-1 text-[12px] text-muted-soft">
                  Compare with {basePicker}
                </div>
              )}
            </div>
          ) : (
            <ChangesPage
              diffs={diffs}
              changes={branchChanges}
              review={effectiveReview}
              mode={mode}
              onMode={setMode}
              git={READ_ONLY_GIT}
              running={running}
              onAskAgent={({text, intent}) => void handleAsk(text, intent)}
              onSend={summary => {
                const {comments, quotes} = effectiveReview;

                return handleAsk(
                  quotes.length || comments.length
                    ? commentsMessage(effectiveReview, summary)
                    : formatReview([], summary),
                  undefined,
                  {
                    comments: new Set(comments.map(c => c.id)),
                    quotes: new Set(quotes.map(q => q.id)),
                  },
                );
              }}
              onSelect={handleSelectComment}
              scope={{
                mode: 'branch',
                onMode: () => {},
                uncommittedCount: 0,
                branchCount: branchChanges.length,
                hideUncommitted: true,
                reviewUnavailable: readOnly
                  ? 'Read-only checkout'
                  : !threadId
                    ? 'Start a thread in this checkout to review'
                    : undefined,
                baseLabel,
                basePicker,
                pr: livePr,
                onPostPrReview:
                  threadId && !blocked
                    ? input => host.postPrReview(threadId, input)
                    : undefined,
              }}
            />
          )}
        </div>
      </div>

      {renderPanel(panelHeader, panelContent)}
    </div>
  );
}
