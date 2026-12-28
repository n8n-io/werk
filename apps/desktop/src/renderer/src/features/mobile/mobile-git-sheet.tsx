import type {
  Placement,
  Workspace,
  ThreadSummary,
} from '@n8n-werk/protocol/host-api/types';
import {
  AlertTriangleIcon,
  FileDiffIcon,
  GitBranchIcon,
  Loader2Icon,
} from 'lucide-react';
import {type ReactNode, useMemo} from 'react';

import {GitNotice} from '@/features/sidebar/git-notice';
import {
  mainActions,
  type PlaceAction,
  worktreeActions,
} from '@/features/sidebar/place-actions';
import {useGitActions} from '@/features/sidebar/use-git-actions';
import {useWorktreeStatus} from '@/features/sidebar/use-worktree-status';
import type {Place} from '@/lib/places';

import {MobileSheet} from './mobile-sheet';

interface MobileGitSheetProps {
  open: boolean;
  onClose: () => void;
  project: Workspace;
  threads: ThreadSummary[];
  place: Place | null;
  branchLabel: string | null;
  conflictsCount: number;
  onOpenConflicts?: () => void;
  onReviewAll?: () => void;
  sourceControl: ReactNode;
}

/**
 * Lazy wrapper: avoids running `useWorktreeStatus` and `useGitActions` polling
 * on every mobile screen when the Git sheet is closed.
 */
export function MobileGitSheet(props: MobileGitSheetProps): ReactNode {
  if (!props.open) return null;

  return <MobileGitSheetInner {...props} />;
}

function MobileGitSheetInner({
  open,
  onClose,
  project,
  threads,
  place,
  branchLabel,
  conflictsCount,
  onOpenConflicts,
  onReviewAll,
  sourceControl,
}: MobileGitSheetProps): ReactNode {
  const placement: Placement = place?.placement ?? 'local';
  const worktreeId = place?.worktreeId ?? null;
  const worktree = useMemo(
    () =>
      worktreeId ? project.worktrees.find(w => w.id === worktreeId) : undefined,
    [project.worktrees, worktreeId],
  );

  const [localStatus, reloadLocal] = useWorktreeStatus(
    project.id,
    open && placement === 'local',
    'mobile',
    'local',
  );

  const [cloudStatus, reloadCloud] = useWorktreeStatus(
    project.id,
    open && placement === 'cloud',
    'mobile',
    'cloud',
  );

  const status = placement === 'cloud' ? cloudStatus : localStatus;
  const gitActions = useGitActions(project, threads, reloadLocal, reloadCloud);

  const actions: PlaceAction[] = (() => {
    if (!status?.git) return [];
    const defaultBranch = status.defaultBranch ?? null;

    if (worktree) {
      const ws = status.worktrees[worktree.id];
      const base = defaultBranch;
      const blocked =
        Boolean(defaultBranch) &&
        worktree.repos.some(r => r.branch === defaultBranch);

      return worktreeActions({
        project,
        worktree,
        branch:
          branchLabel ??
          worktree.repos.map(r => r.branch).join(', ') ??
          worktree.name,
        base,
        defaultBranch,
        busy: gitActions.busy,
        ws,
        run: gitActions.run,
        blocked,
        placement,
        onPull: b => void gitActions.pullWorktree(worktree.id, b, placement),
        onPush: b => void gitActions.pushPlace(worktree.id, b, placement),
        onFetch: () => void gitActions.fetchAll(worktree.id, placement),
      });
    }

    const branch = status.branch ?? null;
    const base =
      defaultBranch && branch && branch !== defaultBranch
        ? defaultBranch
        : null;

    return mainActions({
      project,
      placement,
      status: status.current,
      branch,
      base,
      busy: gitActions.busy,
      run: gitActions.run,
      mergeBlocked: project.worktrees.some(
        w =>
          Boolean(defaultBranch) &&
          branch !== defaultBranch &&
          !w.problem &&
          w.repos.some(r => r.branch === defaultBranch),
      ),
      onPull: b => {
        if (b) void gitActions.pullLocal(b, placement);
      },
      onPush: b => {
        if (b) void gitActions.pushPlace(null, b, placement);
      },
      onFetch: () => void gitActions.fetchAll(placement, placement),
    });
  })();

  const notice = gitActions.notice;

  return (
    <>
      {notice && (
        <GitNotice
          notice={notice}
          onDismiss={n => gitActions.setNotice(cur => (cur === n ? null : cur))}
          onResolve={() => {
            const p = notice.placement ?? placement;
            void gitActions.askAgent(
              notice.inLocal ? null : (notice.worktreeId ?? worktreeId),
              p,
            );

            onClose();
          }}
          onResolveManually={
            onOpenConflicts
              ? () => {
                  onClose();
                  onOpenConflicts();
                }
              : undefined
          }
          onFix={
            notice.result?.blocked && notice.again
              ? () => {
                  const blocked = notice.result?.blocked;
                  const again = notice.again;
                  if (!blocked || !again) return;
                  const verb =
                    again.verb === 'merge'
                      ? 'Merging…'
                      : again.verb === 'rebase'
                        ? 'Rebasing…'
                        : 'Updating…';

                  void gitActions.run(() => again.run(blocked), {
                    activity: {
                      at: worktreeId ?? placement,
                      title: verb,
                      text: verb,
                    },
                    worktreeId: notice.worktreeId,
                    inLocal: notice.inLocal,
                    again,
                    placement: notice.placement,
                  });
                }
              : undefined
          }
        />
      )}
      <MobileSheet
        open={open}
        onClose={onClose}
        tall
        title={
          <span className="flex items-center gap-1.5">
            <GitBranchIcon size={15} className="shrink-0 text-muted-ink" />
            <span className="truncate font-mono text-[14px]">
              {branchLabel || 'Git & Branch'}
            </span>
          </span>
        }
        subtitle={
          gitActions.activity
            ? gitActions.activity.text
            : `${project.name} · ${worktree ? worktree.name : placement === 'cloud' ? 'Cloud' : 'Local'}`
        }
        headerRight={
          onReviewAll ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onReviewAll();
              }}
              className="flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-hairline bg-surface px-3 text-[12.5px] font-medium text-ink transition-colors hover:bg-floor-hover"
            >
              <FileDiffIcon size={13} className="text-muted-ink" />
              Review
            </button>
          ) : undefined
        }
      >
        {(conflictsCount > 0 || actions.length > 0 || gitActions.activity) && (
          <div className="shrink-0 border-b border-hairline-soft bg-canvas/50 px-4 py-2.5">
            {gitActions.activity && (
              <div className="mb-2 flex items-center gap-1.5 type-caption text-muted-ink">
                <Loader2Icon size={12} className="animate-spin" />
                <span className="truncate">{gitActions.activity.text}</span>
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {conflictsCount > 0 && onOpenConflicts && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenConflicts();
                  }}
                  className="flex min-h-[34px] items-center gap-1.5 rounded-[var(--radius-control)] bg-ink px-3 py-1.5 text-[12.5px] font-medium text-surface transition-colors hover:bg-ink/85"
                >
                  <AlertTriangleIcon size={13} />
                  Resolve {conflictsCount}{' '}
                  {conflictsCount === 1 ? 'conflict' : 'conflicts'}
                </button>
              )}
              {actions.map(action => {
                const Icon = action.icon;

                return (
                  <button
                    key={action.key}
                    type="button"
                    disabled={
                      Boolean(action.blocked) || gitActions.busy !== null
                    }
                    title={action.blocked}
                    onClick={action.act}
                    className="flex min-h-[34px] items-center gap-1.5 rounded-[var(--radius-control)] border border-hairline bg-surface px-3 py-1.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-floor-hover disabled:opacity-40"
                  >
                    <Icon size={13} />
                    <span>{action.label}</span>
                    {action.hint && (
                      <span className="text-[11px] text-muted-ink">
                        {action.hint}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {sourceControl}
        </div>
      </MobileSheet>
    </>
  );
}
