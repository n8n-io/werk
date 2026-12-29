import type {
  BranchStatus,
  MergeBlocked,
  Placement,
  Workspace,
  Worktree,
} from '@n8n-werk/protocol/host-api/types';
import {
  ArrowDownToLineIcon,
  ArrowUpFromLineIcon,
  GitMergeIcon,
  GitPullRequestArrowIcon,
  type LucideIcon,
  RefreshCwIcon,
} from 'lucide-react';

import {host} from '@/lib/host';

import type {Activity} from './activity-line';
import {hasConflicts} from './place-format';
import type {Run} from './use-git-actions';

/**
 * A git action a place offers on its branch, grouped into Conflicts, Sync (remote) and Branch (base) sections.
 * Shown in the unified git popover across the sidebar, right Git panel, and composer bar.
 */
export interface PlaceAction {
  key: 'resolve' | 'pull' | 'push' | 'fetch' | 'update' | 'rebase' | 'merge';
  group: 'conflicts' | 'sync' | 'branch';
  label: string;
  icon: LucideIcon;
  /** Muted on the right in the popover, e.g. "3 new" or "↑2". */
  hint?: string;
  /** Highlights urgent actions like resolving conflicts. */
  tone?: 'attention';
  /** Why it can't run now, when it can't. */
  blocked?: string;
  act: () => void;
}

/** Plain explanation for why sync/branch actions wait while a merge or rebase is unfinished. */
function conflictBlock(status: BranchStatus | undefined): string | undefined {
  if (!status || !hasConflicts(status)) return undefined;

  return status.conflicts > 0
    ? `Resolve ${status.conflicts} ${status.conflicts === 1 ? 'conflict' : 'conflicts'} first`
    : 'Finish or abort the merge or rebase first';
}

/** Top-of-menu shortcut to resolve conflicts or finish a paused merge/rebase. */
function resolveAction(
  status: BranchStatus | undefined,
  onConflicts: (() => void) | undefined,
): PlaceAction | null {
  if (!onConflicts || !status || !hasConflicts(status)) return null;

  return {
    key: 'resolve',
    group: 'conflicts',
    label:
      status.conflicts > 0 ? 'Resolve conflicts…' : 'Finish merge or rebase…',
    icon: GitMergeIcon,
    hint:
      status.conflicts > 0
        ? `${status.conflicts} ${status.conflicts === 1 ? 'file' : 'files'}`
        : undefined,
    tone: 'attention',
    act: onConflicts,
  };
}

const BUSY = 'Another git change is running';

/** What a place's row says while its base is brought in. */
const syncing = (
  at: string,
  strategy: 'merge' | 'rebase',
  base: string,
  place: string,
): Activity =>
  strategy === 'merge'
    ? {
        at,
        text: `Merging from ${base}…`,
        title: `Merging ${base} into ${place}`,
      }
    : {
        at,
        text: `Rebasing onto ${base}…`,
        title: `Rebasing ${place} onto ${base}`,
      };

/** Brings a base's new commits in: `merge` keeps the branch's history, `rebase` replays its commits on top. */
function updates({
  base,
  behind,
  why,
  sync,
}: {
  base: string;
  behind: number | undefined;
  why: string | undefined;
  sync: (strategy: 'merge' | 'rebase') => void;
}): PlaceAction[] {
  const blocked = why ?? (behind === 0 ? `Up to date with ${base}` : undefined);
  const hint = behind ? `${behind} new` : undefined;

  return [
    {
      key: 'update',
      group: 'branch',
      label: `Merge from ${base}`,
      icon: RefreshCwIcon,
      hint,
      blocked,
      act: () => sync('merge'),
    },
    {
      key: 'rebase',
      group: 'branch',
      label: `Rebase onto ${base}`,
      icon: GitPullRequestArrowIcon,
      hint,
      blocked,
      act: () => {
        if (
          !confirm(
            `Rebase onto ${base}?\nThe branch's commits are replayed on top of ${base}, so they get new ids. If it was pushed, the next push needs --force-with-lease.`,
          )
        )
          return;
        sync('rebase');
      },
    },
  ];
}

/** Remote sync actions shared by main checkouts and worktrees: pull, push/publish, and fetch. */
function syncActions({
  branch,
  unpushed,
  hasUpstream,
  why,
  fetchWhy,
  onPull,
  onPush,
  onFetch,
}: {
  branch: string;
  unpushed: number | undefined;
  /** When explicitly false, the branch has no upstream yet so Push is shown as "Publish branch". */
  hasUpstream?: boolean;
  why: string | undefined;
  /** Fetch is read-only and still safe while conflicts are pending, so only busy/problem blocks it. */
  fetchWhy?: string | undefined;
  onPull?: () => void;
  onPush?: () => void;
  onFetch?: () => void;
}): PlaceAction[] {
  const actions: PlaceAction[] = [];

  if (onPull) {
    actions.push({
      key: 'pull',
      group: 'sync',
      label: `Pull ${branch}`,
      icon: ArrowDownToLineIcon,
      blocked: why,
      act: onPull,
    });
  }

  if (onPush) {
    const publish = hasUpstream === false;
    const count = unpushed ?? 0;
    const pushWhy =
      why ?? (!publish && count === 0 ? 'Nothing to push' : undefined);

    actions.push({
      key: 'push',
      group: 'sync',
      label: publish ? 'Publish branch' : `Push ${branch}`,
      icon: ArrowUpFromLineIcon,
      hint: count > 0 ? `↑${count}` : undefined,
      blocked: pushWhy,
      act: onPush,
    });
  }

  if (onFetch) {
    actions.push({
      key: 'fetch',
      group: 'sync',
      label: 'Fetch all remotes',
      icon: RefreshCwIcon,
      blocked: fetchWhy ?? why,
      act: onFetch,
    });
  }

  return actions;
}

/** Local's (or Cloud's main checkout's) actions: sync with remote, and merge from, rebase onto and merge into its base. */
export function mainActions({
  project,
  placement: pl,
  status,
  branch,
  base,
  busy,
  run,
  mergeBlocked,
  hasUpstream,
  onPull,
  onPush,
  onFetch,
  onConflicts,
}: {
  project: Workspace;
  placement: Placement;
  status: BranchStatus | undefined;
  /** Its branch; null while detached. */
  branch: string | null;
  /** What it updates from and merges into: the default branch, unless it's on it. */
  base: string | null;
  busy: boolean;
  run: Run;
  /** A worktree holds the default branch, so nothing can be merged into it yet. */
  mergeBlocked: boolean;
  hasUpstream?: boolean;
  onPull: (branch: string) => void;
  onPush?: (branch: string) => void;
  onFetch?: () => void;
  onConflicts?: () => void;
}): PlaceAction[] {
  const resolve = resolveAction(status, onConflicts);
  if (!branch) return resolve ? [resolve] : [];
  const main = pl === 'cloud' ? 'Cloud' : 'Local';
  const busyWhy = busy ? BUSY : undefined;
  const why = busyWhy ?? conflictBlock(status);
  const actions: PlaceAction[] = [
    ...(resolve ? [resolve] : []),
    ...syncActions({
      branch,
      unpushed: status?.unpushed,
      hasUpstream,
      why,
      fetchWhy: busyWhy,
      onPull: () => onPull(branch),
      onPush: onPush ? () => onPush(branch) : undefined,
      onFetch,
    }),
  ];

  if (!base || !status) return actions;
  let mergeWhy = why;
  if (!mergeWhy && mergeBlocked)
    mergeWhy = `A worktree has ${base} checked out`;
  if (!mergeWhy && status.ahead === 0)
    mergeWhy = `Nothing to merge into ${base}`;

  actions.push(
    ...updates({
      base,
      behind: status.behind,
      why,
      sync: strategy => {
        // Conflicts land in the main checkout, which is where the agent is sent to resolve them.
        const sync = (commit: boolean) =>
          host.syncCurrent(project.id, {strategy, commit}, pl);

        void run(() => sync(false), {
          activity: syncing(pl, strategy, base, main),
          inLocal: true,
          again: {
            verb: strategy === 'merge' ? 'update' : 'rebase',
            run: b => sync(b.commit),
          },
          placement: pl,
        });
      },
    }),
    {
      key: 'merge',
      group: 'branch',
      label: `Merge into ${base}`,
      icon: GitMergeIcon,
      hint: commits(status.ahead),
      blocked: mergeWhy,
      act: () => {
        if (
          !confirm(
            `Merge ${branch} into ${base}?\n${main} switches to ${base} for the merge and stays on it.`,
          )
        )
          return;
        const merge = (commit: boolean) =>
          host.mergeCurrent(project.id, {commit}, pl);

        void run(() => merge(false), {
          activity: {
            at: pl,
            text: `Merging into ${base}…`,
            title: `Merging ${branch} into ${base} in ${main}`,
          },
          inLocal: true,
          again: {verb: 'merge', run: b => merge(b.commit)},
          placement: pl,
        });
      },
    },
  );

  return actions;
}

/**
 * A worktree's actions: sync with remote, merge from or rebase onto its base, and merge into it. A worktree made from
 * another branch (stacked) merges into that branch; one without a base, or made from a remote one, into the default.
 */
export function worktreeActions({
  project,
  worktree,
  branch,
  base,
  defaultBranch,
  busy,
  ws,
  run,
  blocked,
  placement,
  hasUpstream,
  onPull,
  onPush,
  onFetch,
  onConflicts,
}: {
  project: Workspace;
  worktree: Worktree;
  /** Its branches, as shown. */
  branch: string;
  base: string | null;
  defaultBranch: string | null;
  busy: boolean;
  ws: BranchStatus | undefined;
  run: Run;
  /** It holds the default branch, so nothing can be merged into it until it swaps with Local. */
  blocked: boolean;
  placement: Placement;
  hasUpstream?: boolean;
  onPull?: (branch: string) => void;
  onPush?: (branch: string) => void;
  onFetch?: () => void;
  onConflicts?: () => void;
}): PlaceAction[] {
  const resolve = resolveAction(ws, onConflicts);
  const baseWhy = busy ? BUSY : (worktree.problem ?? undefined);
  const why = baseWhy ?? conflictBlock(ws);
  // As the host picks it: the base while it's a local branch, which a remote one (`origin/x`) isn't.
  const local = base && !base.startsWith('origin/') ? base : null;
  const target = local ?? defaultBranch ?? 'the default branch';
  const main = placement === 'cloud' ? 'Cloud' : 'Local';
  // Git won't check a branch out twice, so a parent branch open in another worktree can't take the merge in Local.
  const holder = project.worktrees.find(
    w =>
      w.id !== worktree.id &&
      (w.placement ?? 'local') === placement &&
      w.repos.some(r => r.branch === target),
  );

  const actions: PlaceAction[] = [
    ...(resolve ? [resolve] : []),
    ...syncActions({
      branch,
      unpushed: ws?.unpushed,
      hasUpstream,
      why,
      fetchWhy: baseWhy,
      onPull: onPull ? () => onPull(branch) : undefined,
      onPush: onPush ? () => onPush(branch) : undefined,
      onFetch,
    }),
  ];

  if (base)
    actions.push(
      ...updates({
        base,
        behind: ws?.behind,
        why,
        sync: strategy => {
          const sync = (commit: boolean) =>
            host.syncWorktree(project.id, worktree.id, {strategy, commit});

          void run(() => sync(false), {
            activity: syncing(worktree.id, strategy, base, worktree.name),
            worktreeId: worktree.id,
            again: {
              verb: strategy === 'merge' ? 'update' : 'rebase',
              run: b => sync(b.commit),
            },
            placement,
          });
        },
      }),
    );

  let mergeWhy = why;
  if (!mergeWhy && holder)
    mergeWhy = `${target} is checked out in the ${holder.name} worktree`;
  // `ahead` is counted against the worktree's base, so it only counts toward the target when that's the base.
  if (!mergeWhy && target === base && ws?.ahead === 0)
    mergeWhy = `Nothing to merge into ${target}`;

  if (!blocked)
    actions.push({
      key: 'merge',
      group: 'branch',
      label: `Merge into ${target}`,
      icon: GitMergeIcon,
      hint: target === base ? commits(ws?.ahead ?? 0) : undefined,
      blocked: mergeWhy,
      act: () => {
        if (
          !confirm(
            `Merge ${branch} into ${target}?\nThe merge happens in ${main}. Then ${worktree.name} is removed and its threads move to ${main}.`,
          )
        )
          return;
        const merge = (b: MergeBlocked) =>
          host.mergeWorktree(project.id, worktree.id, {
            commit: b.commit,
            switchMain: b.switchTo !== null,
          });

        void run(() => merge({commit: false, switchTo: null}), {
          activity: {
            at: worktree.id,
            text: `Merging into ${target}…`,
            title: `Merging ${branch} into ${target} in ${main}`,
          },
          worktreeId: worktree.id,
          inLocal: true,
          again: {verb: 'merge', run: merge},
          placement,
        });
      },
    });

  return actions;
}

const commits = (n: number) =>
  n ? `${n} ${n === 1 ? 'commit' : 'commits'}` : undefined;
