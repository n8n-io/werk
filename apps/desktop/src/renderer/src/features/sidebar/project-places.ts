import {usesWorkspaceThreads} from '@n8n-werk/protocol/host-api/types';
import type {
  BranchPr,
  Placement,
  Workspace,
  RepoBranchStatus,
  ThreadSummary,
  AppState,
  WorkspaceGroup,
  Worktree,
  WorktreeStatus,
} from '@n8n-werk/protocol/host-api/types';

import {worktreeFinished} from './place-format';

/**
 * The threads a project's sidebar rows count: runs of the old automations are listed with the bot that took each over,
 * and a bot's own threads are opened from its conversation.
 */
export const sidebarThreads = (
  threads: readonly ThreadSummary[],
  workspaceId: string,
): ThreadSummary[] =>
  threads.filter(
    t =>
      t.workspaceId === workspaceId &&
      !t.archivedAt &&
      !t.automationId &&
      !t.reviewOf &&
      !t.privateTo,
  );

/** Filter only what the column lists. Git operations and workspace pages still use the complete project. */
export function groupPlaces(
  project: Workspace,
  threads: ThreadSummary[],
  group: WorkspaceGroup,
): {visibleWorktrees: Worktree[]; visibleThreads: ThreadSummary[]} {
  const isDefault = group.id === 'default';
  const ids = new Set(
    isDefault
      ? project.groups?.flatMap(g => (g.id === 'default' ? [] : g.worktreeIds))
      : group.worktreeIds,
  );

  // Worktrees carry all their threads. Plain threads carry their own assignment.
  const visible = (id: string) => (isDefault ? !ids.has(id) : ids.has(id));

  return {
    visibleWorktrees: project.worktrees.filter(w => visible(w.id)),
    visibleThreads: threads.filter(t =>
      t.worktreeId === null
        ? (t.workspaceGroupId ?? 'default') === group.id
        : visible(t.worktreeId),
    ),
  };
}

/**
 * The folders without the worktrees in `gone` or their threads: the ones listed elsewhere, in the shared Closed
 * section. What a folder counts, marks unread, reveals and steps through then matches what it shows.
 */
export function withoutWorktrees<
  T extends {visibleWorktrees: Worktree[]; visibleThreads: ThreadSummary[]},
>(sections: T[], gone: ReadonlySet<string>): T[] {
  if (!gone.size) return sections;

  return sections.map(section => ({
    ...section,
    visibleWorktrees: section.visibleWorktrees.filter(w => !gone.has(w.id)),
    visibleThreads: section.visibleThreads.filter(
      t => t.worktreeId === null || !gone.has(t.worktreeId),
    ),
  }));
}

/** Worktrees on a placement that are finished and belong in the shared Closed section. */
export function finishedWorktreeIds(
  worktrees: readonly Worktree[],
  status: WorktreeStatus | null | undefined,
  prs: Readonly<Record<string, BranchPr | null | undefined>>,
  threads: readonly ThreadSummary[],
  placement: Placement,
  hiddenIds: ReadonlySet<string>,
): string[] {
  return worktrees
    .filter(
      w =>
        (w.placement ?? 'local') === placement &&
        !hiddenIds.has(w.id) &&
        worktreeFinished(
          w,
          status?.worktrees[w.id],
          prs[w.id],
          threads.some(t => t.worktreeId === w.id),
        ) !== null,
    )
    .map(w => w.id);
}

/** Appends visible threads from the shared Closed section (newline-separated IDs) to the folder archive order. */
export function appendListedThreads(
  listed: ThreadSummary[],
  closedListed: string,
  threads: readonly ThreadSummary[],
): ThreadSummary[] {
  if (!closedListed) return listed;
  const byId = new Map(threads.map(t => [t.id, t]));

  return [
    ...listed,
    ...closedListed.split('\n').flatMap(id => byId.get(id) ?? []),
  ];
}

/**
 * The place a project lights for the open new thread page. A worktree is in one project. The main checkout is shared:
 * its page belongs to the project the thread was started in, Default when none.
 */
export const groupDraftPlace = (
  draftPlace: string | null,
  draftGroupId: string | undefined,
  groupId: string,
): string | null =>
  (draftPlace === 'local' || draftPlace === 'cloud') &&
  (draftGroupId ?? 'default') !== groupId
    ? null
    : draftPlace;

/** The items with the empty ones moved to the end; both parts keep their order. */
export function emptyLast<T>(
  items: readonly T[],
  isEmpty: (item: T) => boolean,
): T[] {
  return [...items.filter(i => !isEmpty(i)), ...items.filter(i => isEmpty(i))];
}

/**
 * The worktree a blank thread starts in for a project other than Default, which alone owns the main checkout: the one
 * of the thread last opened in the project, else its first on the machine shown, else its first. Undefined when the
 * project has no usable worktree: a broken one, or one on a machine the workspace can't use now, doesn't count.
 */
export function groupThreadWorktree(
  worktrees: readonly Worktree[],
  threads: readonly ThreadSummary[],
  lastThreadId: unknown,
  placement: Placement,
  placements: readonly Placement[],
): Worktree | undefined {
  const usable = worktrees.filter(
    w => !w.problem && placements.includes(w.placement ?? 'local'),
  );

  const last = threads.find(t => t.id === lastThreadId)?.worktreeId;

  return (
    usable.find(w => w.id === last) ??
    usable.find(w => (w.placement ?? 'local') === placement) ??
    usable[0]
  );
}

/**
 * What says a project's places changed: a turn finishing, a source or worktree added or removed. Running threads only
 * count once they settle, so a burst of agents starting doesn't ask git again for every one of them.
 */
export const placesSignature = (
  project: Workspace,
  threads: readonly ThreadSummary[],
): string =>
  [
    project.sources
      .map(s =>
        s.kind === 'folder'
          ? `${s.id}:${s.kind}:${s.name}:${s.path}:${s.problem ?? ''}`
          : `${s.id}:${s.kind}:${s.name}:${s.url}:${s.branch ?? ''}:${s.problem ?? ''}`,
      )
      .join(),
    project.worktrees
      .map(w => w.id)
      .sort()
      .join(),
    ...threads
      .filter(t => t.status !== 'running')
      .map(t => `${t.id}${t.status}${t.updatedAt}`),
  ].join('|');

/** Persistent fold key for whether a multi-repo main checkout's per-repo list is expanded. */
export const reposOpenKey = (placement: Placement): string =>
  `${placement}:repos-open`;

interface MainRepoView {
  /** More than one git repository is in the checkout. */
  multiRepo: boolean;
  /** Repositories are checked out on different branches. */
  split: boolean;
  /** Whether the user can toggle the per-repo list (multi-repo on a shared branch). */
  canToggleRepos: boolean;
  /** Whether the per-repo list is currently visible under the main checkout header. */
  showRepos: boolean;
  /** Whether the branch tooltip should include the per-repo breakdown. */
  showRepoTooltip: boolean;
}

/**
 * Decides how a multi-repo main checkout header displays its repositories:
 * - When repos are on different branches (`split`), the per-repo list is always shown.
 * - When all repos share one branch (`!split`), the user can expand/collapse the per-repo list via `reposOpen`.
 * - Whenever there are multiple repos, the hover tooltip lists every repo and its branch.
 */
export function mainRepoView(
  hasGit: boolean,
  repos: readonly Pick<RepoBranchStatus, 'branch'>[],
  reposOpen: boolean,
): MainRepoView {
  const multiRepo = hasGit && repos.length > 1;
  const split = multiRepo && new Set(repos.map(r => r.branch)).size > 1;
  const canToggleRepos = multiRepo && !split;
  const showRepos = multiRepo && (split || reposOpen);
  const showRepoTooltip = multiRepo;

  return {multiRepo, split, canToggleRepos, showRepos, showRepoTooltip};
}

/**
 * The machine holding a project's own checkout, whose git decides whether the project has places and names its
 * threads: this computer, or on a cloud-only server (no computer of its own) the project's cloud machine.
 */
export const homePlacement = (workspace: AppState): Placement =>
  workspace.local === false ? 'cloud' : 'local';

/** Whether the project has a remote git repo identity (synced from another host or added as a repo) or a cloud machine. */
export const hasProjectCloudGit = (project: Workspace): boolean =>
  project.cloud?.state === 'ready' ||
  project.sources.some(s => s.kind === 'repo' || Boolean(s.repo?.remote));

/** Plain projects group threads directly, without branches or worktrees. */
export const isPlainProject = (
  status: WorktreeStatus | null,
  project: Workspace,
): boolean =>
  status?.git !== true &&
  usesWorkspaceThreads(project) &&
  project.cloud?.state !== 'ready';

/** Whether a place tree's main checkout needs its own collapsible header row. Without git or worktrees, the top machine switch already names Local vs Cloud. */
export const showMainPlaceHeader = (
  status: WorktreeStatus | null,
  worktreeCount: number,
  pendingCount: number,
): boolean => status?.git === true || worktreeCount > 0 || pendingCount > 0;

export type CloudSidebarView = 'none' | 'tree' | 'setup';

/**
 * What the Cloud side of `ProjectThreads` renders:
 * - On a local host (`cloudHome === false`), a project without local git has no Cloud (`'none'`).
 * - On a cloud-only host (`cloudHome === true`), always show `'tree'` when the cloud machine is ready,
 *   or `'setup'` otherwise, never `'none'`, even before `cloudStatus?.git` is true.
 */
export function cloudSidebarView({
  cloudHome,
  hasGit,
  cloudReady,
}: {
  cloudHome: boolean;
  hasGit: boolean;
  cloudReady: boolean;
}): CloudSidebarView {
  if (!cloudHome && !hasGit) return 'none';

  return cloudReady ? 'tree' : 'setup';
}

/**
 * Synced threads in a project that the Cloud place view does not list on a cloud-only host:
 * - Before Cloud is ready (`cloudReady === false`), `CloudSetupPlace` only shows the setup row, so all
 *   project threads stay visible underneath it.
 * - Once Cloud is ready (`cloudReady === true`), `PlaceTree('cloud')` lists cloud main threads and cloud
 *   worktree threads, so synced local threads remain visible and navigable underneath.
 */
export function cloudFallbackThreads(
  project: Workspace,
  threads: readonly ThreadSummary[],
  cloudReady: boolean,
): ThreadSummary[] {
  if (!cloudReady) return [...threads];

  const cloudWorktrees = new Set(
    project.worktrees.filter(w => w.placement === 'cloud').map(w => w.id),
  );

  return threads.filter(t => {
    if (t.worktreeId !== null) return !cloudWorktrees.has(t.worktreeId);

    return t.placement !== 'cloud';
  });
}
