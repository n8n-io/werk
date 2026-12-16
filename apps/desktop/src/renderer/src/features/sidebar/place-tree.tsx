import type {CreateWorktreeInput} from '@n8n-loop/protocol/host-api/inputs';
import type {
  BranchPr,
  GitJob,
  Placement,
  Project,
  RepoBranchStatus,
  ThreadSummary,
  Worktree,
  WorktreeStatus,
} from '@n8n-loop/protocol/host-api/types';
import {CloudIcon, FolderGit2Icon, GitBranchIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {MoreIcon, SpinnerIcon, TrashIcon} from '@/components/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {useFeatureFlag} from '@/features/feature-flags';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {relativeTime} from '@/lib/relative-time';
import {cn} from '@/lib/utils';

import {type Activity, ActivityLine} from './activity-line';
import {BranchPicker} from './branch-picker';
import {mainActions, worktreeActions} from './place-actions';
import {PlaceActionsPicker} from './place-actions-picker';
import {usePlaceFolds} from './place-folds';
import {
  BRANCH_LINE,
  branchesOf,
  displayPath,
  repoLine,
  repoName,
  worktreeFinished,
} from './place-format';
import {PlaceGroup} from './place-group';
import {PlaceHeader} from './place-header';
import {showMainPlaceHeader} from './project-places';
import {SidebarAction, SidebarFold, SidebarFoldRow} from './sidebar-parts';
import type {GitActions} from './use-git-actions';
import {useProjectSort} from './use-project-sort';
import {mainMenu, worktreeMenu} from './worktree-menu';

/** What a place's row shows of its threads, and the git changes running or waiting there. */
interface PlaceProps {
  active: boolean;
  onOpenThread?: () => void;
  threads: ThreadSummary[];
  /** The git change running there, started from the sidebar. */
  activity: Activity | null;
  jobs: GitJob[];
}

/** What a project's places share, whichever machine they're on. */
export interface PlaceShared {
  project: Project;
  /** The project's threads, as the sidebar lists them. */
  threads: ThreadSummary[];
  /** The open thread, lit in its place's list. */
  activeThreadId: string | null;
  /** The place whose new thread page is open, its draft lit: 'local', 'cloud' or a worktree's id. */
  draftPlace: string | null;
  /** The thread the open new thread page drafts a sub-thread of, if it does. */
  draftParentId?: string | null;
  onOpenThread?: () => void;
  git: GitActions;
  /** A place's row props, by its key: 'local', 'cloud' or a worktree's id. */
  placeOf: (key: string, own: ThreadSummary[]) => PlaceProps;
  /** Opens the conflicts page for a main checkout (null) or a worktree, when the app offers one. */
  openConflicts?: (worktreeId: string | null, placement?: Placement) => void;
  onNewWorktree: (placement: Placement) => void;
  /** The worktrees being made. */
  creating: Creating[];
  /** The worktrees being removed. */
  removing: Removing[];
  /** Makes a worktree behind the scenes, with its row and a notice saying so. */
  onCreateWorktree: (input: CreateWorktreeInput) => void;
  /** Removes a worktree behind the scenes, with its row and a notice saying so. */
  onRemoveWorktree: (
    worktreeId: string,
    placement: Placement,
    force: boolean,
  ) => void;
  /** Worktrees on this computer git knows but the sidebar doesn't have, under this computer's places; 0 hides the line. */
  outsideCount?: number;
  /** Opens the picker that adds them. */
  onImportWorktrees?: () => void;
}

/** A worktree being made: what its row shows until it lands. */
export interface Creating {
  placement: Placement;
  name: string;
  /** Its branch, when known. */
  branch: string | null;
  /** The branch a new one is cut from. */
  from: string | null;
  /** When it started: a worktree made since, by its name, is this one, so the stand-in steps aside for it. */
  since: number;
  /** Its place in line among worktrees being made or removed on the machine. */
  turn: number;
}

/** A worktree being removed. */
export interface Removing {
  worktreeId: string;
  placement: Placement;
  /** Its place in line among worktrees being made or removed on the machine. */
  turn: number;
}

/** Whether a worktree operation waits for an earlier one on the same machine: the host does one at a time. */
function waits(
  shared: PlaceShared,
  placement: Placement,
  turn: number,
): boolean {
  return [...shared.creating, ...shared.removing].some(
    o => o.placement === placement && o.turn < turn,
  );
}

/**
 * A main checkout and its worktrees: Local's on this computer, or Cloud's on the project's machine. Cloud mirrors
 * Local, so both are drawn by the same code; only the machine (and what only a folder here can do) differs.
 */
export function PlaceTree({
  shared,
  placement: pl,
  status,
  prs = {},
  folder,
  cloudItems,
  renaming,
  onRenaming,
}: {
  shared: PlaceShared;
  placement: Placement;
  status: WorktreeStatus | null;
  /** Pull requests for worktree branches, by worktree id. */
  prs?: Record<string, BranchPr | null>;
  /** The project's first folder: Local's path, where its terminal opens. */
  folder: string | null;
  /** Cloud's own menu items. */
  cloudItems: ReactNode;
  /** The worktree whose name is being edited in place. */
  renaming: string | null;
  onRenaming: (worktreeId: string | null) => void;
}): ReactNode {
  const {project, threads, git, placeOf, openConflicts} = shared;
  const boardOn = useFeatureFlag('board');
  const [folds, setFolded] = usePlaceFolds(project.id);
  // Closed starts folded to its one line, so finished work stays out of the way; opening it is remembered.
  const finishedKey = `${pl}:closed-open`;
  const finishedOpen = folds.has(finishedKey);
  const {busy, run} = git;
  const main = pl === 'cloud' ? 'Cloud' : 'Local';
  const defaultBranch = status?.defaultBranch ?? null;
  const localBranch = status?.branch ?? null;
  /** What Local updates from and merges into: the default branch, unless Local is on it. */
  const localBase =
    localBranch && defaultBranch && localBranch !== defaultBranch
      ? defaultBranch
      : null;

  /**
   * A worktree holding the default branch while Local is on another one. Older versions of the app left projects like
   * this; git won't check a branch out twice, so Local can't switch to the default branch or merge into it until the
   * two trade branches.
   */
  const worktrees = project.worktrees.filter(
    w => (w.placement ?? 'local') === pl,
  );

  const stuck = (w: Worktree) =>
    !!defaultBranch &&
    localBranch !== defaultBranch &&
    !w.problem &&
    w.repos.some(r => r.branch === defaultBranch);

  const localNewThread = () => void host.newThread(project.id, undefined, pl);
  const mainThreads = threads.filter(
    t => t.worktreeId === null && t.placement === pl,
  );

  /** Local's git actions, in its branch picker (or their own picker when its repositories are on different branches). */
  const localActions = mainActions({
    project,
    placement: pl,
    status: status?.current,
    branch: localBranch,
    base: localBase,
    busy,
    run,
    mergeBlocked: worktrees.some(stuck),
    onPull: branch => void git.pullLocal(branch, pl),
    onPush: branch => void git.pushPlace(null, branch, pl),
    onFetch: () => void git.fetchAll(pl, pl),
    onConflicts: openConflicts && (() => openConflicts(null, pl)),
  });

  const hasGit = status?.git === true;
  const repos = status?.current.repos ?? [];
  const split = new Set(repos.map(r => r.branch)).size > 1;
  /** Local's branch picker: for one repository when they're on different branches, else for all of them. */
  const picker = (repo?: RepoBranchStatus, icon?: ReactNode) => (
    <BranchPicker
      key={repo?.name ?? ''}
      icon={icon}
      projectId={project.id}
      placement={pl}
      repo={repo?.name}
      current={repo ? repo.branch : localBranch}
      repoCount={repo ? 1 : Math.max(repos.length, 1)}
      dirty={repo ? repo.dirty : (status?.current.dirty ?? 0)}
      disabled={busy}
      onSwitch={(branch, create) =>
        void git.switchLocal(pl, branch, repo?.name, create)
      }
      onAgent={text => void git.askAgentHere(pl, text)}
      onWorktree={branch =>
        shared.onCreateWorktree({existing: branch, placement: pl})
      }
      onGoTo={name => {
        const w = worktrees.find(x => x.name === name);
        if (w) void git.goTo(w.id);
      }}
      onNewWorktree={() => shared.onNewWorktree(pl)}
      // Pulling, updating and merging act on every repository at once, so only the picker for all of them offers them.
      actions={repo ? undefined : localActions}
    />
  );

  // Worktrees being made stand where they will appear, last, until they're in the list.
  const pendingCreating = shared.creating.filter(
    c =>
      c.placement === pl &&
      !worktrees.some(w => w.createdAt >= c.since && w.name === c.name),
  );

  const showMainHeader = showMainPlaceHeader(
    status,
    worktrees.length,
    pendingCreating.length,
  );

  const localGroup = (
    <PlaceGroup
      key={pl}
      project={project}
      place={pl}
      threads={mainThreads}
      activeThreadId={shared.activeThreadId}
      drafting={shared.draftPlace === pl}
      draftParentId={shared.draftParentId ?? null}
      onOpenThread={shared.onOpenThread}
      header={
        showMainHeader
          ? fold => (
              <PlaceHeader
                fold={fold}
                kind={pl}
                name={main}
                // One branch for all repositories: the branch stands in for the name, like a worktree's, and the row's icon
                // opens its picker, so a click on the name goes to the place as it does on a worktree's row.
                title={
                  !hasGit || split ? undefined : (
                    <>
                      {localBranch ?? 'detached HEAD'}
                      {repos.length > 1 && (
                        <span className="text-muted-soft">
                          {' '}
                          · {repos.length} repos
                        </span>
                      )}
                    </>
                  )
                }
                iconPicker={
                  !hasGit
                    ? undefined
                    : icon =>
                        split ? (
                          // No picker for all repositories to hold them, so the actions get their own.
                          <PlaceActionsPicker
                            name={main}
                            actions={localActions}
                            icon={icon}
                          />
                        ) : (
                          picker(undefined, icon)
                        )
                }
                tooltip={[
                  pl === 'cloud'
                    ? "Cloud · the workspace's cloud machine"
                    : `Local · ${folder ? displayPath(folder) : 'no local folder linked on this computer'}`,
                  pl === 'cloud'
                    ? 'Its own checkout, kept between threads. Threads here run on the machine.'
                    : folder
                      ? 'Your own checkout: what your terminal and editor see.'
                      : 'Edit the project to link a local folder on this computer, or switch to Cloud.',
                  ...(repos.length
                    ? repos.map(repoLine)
                    : hasGit
                      ? [
                          localBranch
                            ? `On ${localBranch}.`
                            : 'Not on a branch (detached HEAD).',
                        ]
                      : []),
                ].join('\n')}
                branchTooltip={
                  hasGit ? (
                    <BranchTooltip
                      displayName={
                        split ? main : (localBranch ?? 'detached HEAD')
                      }
                      branch={localBranch}
                      repos={
                        split
                          ? repos.map(r => ({name: r.name, branch: r.branch}))
                          : undefined
                      }
                    />
                  ) : undefined
                }
                alwaysShowBranchTooltip={hasGit && split}
                branch={
                  // Repositories on different branches get a line and a picker each under the name.
                  split && (
                    <div className="flex min-w-0 flex-col">
                      {repos.map(r => picker(r))}
                    </div>
                  )
                }
                {...placeOf(pl, mainThreads)}
                status={status?.current}
                base={localBase}
                merged={false}
                onConflicts={openConflicts && (() => openConflicts(null, pl))}
                onNewThread={localNewThread}
                menu={mainMenu({
                  project,
                  placement: pl,
                  status,
                  folder,
                  cloudItems,
                  openConflicts:
                    openConflicts && (() => openConflicts(null, pl)),
                  onNewThread: localNewThread,
                  onNewWorktree: hasGit
                    ? () => shared.onNewWorktree(pl)
                    : undefined,
                })}
              />
            )
          : undefined
      }
    />
  );

  // Worktrees follow Local in their saved order (new ones append at the end). Merged and deleted worktrees move into
  // a collapsible Closed section at the bottom so active work stays at the top.

  const classify = (
    w: Worktree,
  ): {
    ws: WorktreeStatus['worktrees'][string] | undefined;
    pr: BranchPr | null;
    own: ThreadSummary[];
    merged: boolean;
    finished: 'merged' | 'deleted' | null;
  } => {
    const ws = status?.worktrees[w.id];
    const pr = prs[w.id] ?? null;
    const own = threads.filter(t => t.worktreeId === w.id);
    const finished = worktreeFinished(w, ws, pr, own.length > 0);
    const merged = finished === 'merged';

    return {ws, pr, own, merged, finished};
  };

  const confirmAndRemove = (
    w: Worktree,
    branch: string,
    ws: WorktreeStatus['worktrees'][string] | undefined,
    own: ThreadSummary[],
  ) => {
    const dirty = ws?.dirty ?? 0;
    const threadNote =
      own.length === 1
        ? 'Its thread is archived'
        : `Its ${own.length} threads are archived`;

    if (
      !confirm(
        `Remove the ${w.name} worktree${pl === 'cloud' ? ' from Cloud' : ''}?\n${own.length ? `${threadNote}. ` : ''}The ${branch} branch is deleted too, unless it has unmerged work.`,
      )
    )
      return;
    const force = dirty > 0;
    if (
      force &&
      !confirm(
        `It has ${dirty} uncommitted ${dirty === 1 ? 'change' : 'changes'} that will be lost. Remove it anyway?`,
      )
    )
      return;
    shared.onRemoveWorktree(w.id, pl, force);
  };

  const renderWorktree = (
    w: Worktree,
    info: ReturnType<typeof classify>,
    sortable?: {
      dragging: boolean;
      onPointerDown?: (e: React.PointerEvent) => void;
    },
  ): ReactNode => {
    const {ws, pr, own, merged, finished} = info;
    const branch = branchesOf(w);
    const base = w.repos[0]?.baseBranch ?? null;
    const blocked = stuck(w);
    const last = Math.max(0, ...own.map(t => t.updatedAt));
    const going = shared.removing.find(r => r.worktreeId === w.id);
    /** Its git actions, in its row's actions picker. */
    const actions = worktreeActions({
      project,
      worktree: w,
      branch,
      base,
      defaultBranch,
      busy,
      ws,
      run,
      blocked,
      placement: pl,
      onPull: b => void git.pullWorktree(w.id, b, pl),
      onPush: b => void git.pushPlace(w.id, b, pl),
      onFetch: () => void git.fetchAll(w.id, pl),
      onConflicts: openConflicts && (() => openConflicts(w.id, pl)),
    });

    const finishedLine =
      finished === 'deleted'
        ? 'Worktree folder was deleted on disk.'
        : finished === 'merged'
          ? pr?.state === 'merged'
            ? `PR #${pr.number} merged.`
            : `Merged into ${base ?? 'its base branch'}.`
          : null;

    const isBoardWorktree =
      boardOn && Boolean(w.boardManaged || own.some(t => Boolean(t.board)));

    return (
      <PlaceGroup
        key={w.id}
        project={project}
        place={w.id}
        threads={own}
        activeThreadId={shared.activeThreadId}
        drafting={shared.draftPlace === w.id}
        draftParentId={shared.draftParentId ?? null}
        defaultFolded={finished !== null}
        forceFolded={sortable?.dragging ?? false}
        onOpenThread={shared.onOpenThread}
        header={fold => (
          <>
            <PlaceHeader
              fold={fold}
              kind="worktree"
              placement={pl}
              board={isBoardWorktree}
              name={w.name}
              tooltip={[
                `${w.name} · ${isBoardWorktree ? 'board worktree' : 'worktree'}`,
                finishedLine ??
                  'A separate folder n8n Loop keeps for its threads.',
                ...(ws?.repos
                  ? ws.repos.map(
                      r =>
                        `${repoLine(r)}${r.baseBranch ? `, made from ${r.baseBranch}` : ''}`,
                    )
                  : [
                      `On ${branch}${base && base !== defaultBranch ? `, made from ${base}` : ''}.`,
                    ]),
                own.length
                  ? `${own.length} ${own.length === 1 ? 'thread' : 'threads'}, last active ${relativeTime(last)}`
                  : 'No threads yet',
              ].join('\n')}
              branchTooltip={
                <BranchTooltip
                  displayName={w.name}
                  branch={branch}
                  repos={
                    new Set(w.repos.map(r => r.branch)).size > 1
                      ? w.repos.map(r => ({
                          name: repoName(r),
                          branch: r.branch,
                        }))
                      : undefined
                  }
                />
              }
              alwaysShowBranchTooltip={
                new Set(w.repos.map(r => r.branch)).size > 1 ||
                Boolean(branch && w.name !== branch)
              }
              branch={worktreeBranch(w)}
              pending={
                going && (
                  <RemovingLine
                    name={w.name}
                    branch={branch}
                    folders={w.repos.length}
                    threads={own.length}
                    cloud={pl === 'cloud'}
                    waiting={waits(shared, pl, going.turn)}
                  />
                )
              }
              renaming={renaming === w.id && !going}
              onRename={name => {
                onRenaming(null);
                if (name === null || name === w.name) return;
                void host
                  .renameWorktree(project.id, w.id, name)
                  .catch(err => git.setNotice({error: ipcErrorMessage(err)}));
              }}
              onDragPointerDown={sortable?.onPointerDown}
              dragging={sortable?.dragging ?? false}
              {...placeOf(w.id, own)}
              status={ws}
              base={base}
              merged={merged}
              finished={finished}
              onCleanup={
                finished
                  ? () => confirmAndRemove(w, branch, ws, own)
                  : undefined
              }
              problem={
                w.problem ??
                (blocked
                  ? `${defaultBranch} is checked out here, so ${main} can't use it`
                  : null)
              }
              onConflicts={openConflicts && (() => openConflicts(w.id, pl))}
              iconPicker={icon => (
                <PlaceActionsPicker
                  name={w.name}
                  actions={actions}
                  icon={icon}
                  triggerTitle={isBoardWorktree ? null : undefined}
                />
              )}
              onNewThread={() => void host.newThread(project.id, w.id)}
              menu={worktreeMenu({
                project,
                worktree: w,
                branch,
                busy,
                ws,
                run,
                own,
                merged,
                placement: pl,
                onRename: () => onRenaming(w.id),
                onRemove: force => shared.onRemoveWorktree(w.id, pl, force),
                openConflicts: openConflicts && (() => openConflicts(w.id, pl)),
              })}
            />
            {blocked && localBranch && (
              <RepairCard
                text={`${defaultBranch} is checked out in this worktree, so ${main} can't switch to it or merge into it. Swap them: ${main} takes ${defaultBranch} and this worktree takes ${localBranch}, each with its threads.`}
                action={`Swap with ${main}`}
                disabled={busy}
                onRun={() =>
                  void run(() => host.swapWithLocal(project.id, w.id), {
                    activity: {
                      at: w.id,
                      text: `Swapping with ${main}…`,
                      title: `Swapping branches with ${main}`,
                    },
                  })
                }
              />
            )}
          </>
        )}
      />
    );
  };

  const classified = worktrees.map(w => ({w, info: classify(w)}));
  const activeEntries = classified.filter(({info}) => info.finished === null);
  const activeById = new Map(activeEntries.map(entry => [entry.w.id, entry]));
  const activeIds = activeEntries.map(({w}) => w.id);

  const moveWorktree = (id: string, index: number) => {
    const next = [...activeIds];
    const from = next.indexOf(id);
    if (from === -1 || from === index) return;
    next.splice(from, 1);
    next.splice(index, 0, id);
    void host
      .reorderWorktrees(project.id, next)
      .catch(err => git.setNotice({error: ipcErrorMessage(err)}));
  };

  const sort = useProjectSort(activeIds, moveWorktree);
  const canReorder = sort.order.length > 1;
  const activeWorktreeGroups =
    sort.order.length > 0 ? (
      <div
        className={cn(
          'relative',
          sort.dragging && 'select-none [&_*]:pointer-events-none',
        )}
      >
        {sort.order.map(id => {
          const entry = activeById.get(id);
          if (!entry) return null;
          const {w, info} = entry;

          return (
            <div
              key={w.id}
              ref={sort.ref(w.id)}
              style={sort.styleFor(w.id)}
              role="presentation"
              className="relative"
              onKeyDown={e => {
                if (renaming === w.id || !e.altKey || !e.shiftKey) return;

                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                  e.preventDefault();
                  sort.moveBy(w.id, e.key === 'ArrowUp' ? -1 : 1);
                }
              }}
            >
              {renderWorktree(w, info, {
                dragging: sort.dragging === w.id,
                onPointerDown: canReorder
                  ? e => sort.onPointerDown(w.id, e)
                  : undefined,
              })}
            </div>
          );
        })}
      </div>
    ) : null;

  const finishedEntries = classified.filter(({info}) => info.finished !== null);
  const shownFinishedEntries = finishedOpen
    ? finishedEntries
    : finishedEntries.filter(
        ({w, info}) =>
          shared.draftPlace === w.id ||
          (shared.activeThreadId !== null &&
            info.own.some(t => t.id === shared.activeThreadId)),
      );

  const cleanupAllFinished = () => {
    const dirtyCount = finishedEntries.filter(
      ({info}) => (info.ws?.dirty ?? 0) > 0,
    ).length;

    const totalThreads = finishedEntries.reduce(
      (sum, {info}) => sum + info.own.length,
      0,
    );

    const threadNote = totalThreads
      ? `Its ${totalThreads === 1 ? 'thread is' : `${totalThreads} threads are`} archived. `
      : '';

    if (
      !confirm(
        `Delete ${finishedEntries.length} closed ${finishedEntries.length === 1 ? 'worktree' : 'worktrees'}?\n${threadNote}Branches are deleted too, unless they have unmerged work.`,
      )
    )
      return;
    const force =
      dirtyCount > 0 &&
      confirm(
        `${dirtyCount} of them ${dirtyCount === 1 ? 'has' : 'have'} uncommitted changes that will be lost. Remove those anyway?`,
      );

    for (const {w, info} of finishedEntries) {
      const hasDirty = (info.ws?.dirty ?? 0) > 0;
      if (hasDirty && !force) continue;
      shared.onRemoveWorktree(w.id, pl, hasDirty);
    }
  };

  const pending = pendingCreating.map(c => (
    <div key={`creating-${c.turn}`}>
      <PlaceHeader
        kind="worktree"
        name={c.name}
        tooltip={`${c.name} · worktree, being made`}
        branch={null}
        pending={
          <CreatingLine creating={c} waiting={waits(shared, pl, c.turn)} />
        }
        base={null}
        merged={false}
        menu={null}
        onNewThread={() => {}}
      />
    </div>
  ));

  return (
    <>
      {localGroup}
      {activeWorktreeGroups}
      {pending}
      {pl === 'local' && shared.outsideCount && shared.onImportWorktrees ? (
        <button
          type="button"
          onClick={shared.onImportWorktrees}
          title="Worktrees of this repository made outside n8n Loop"
          className="group mt-1 flex w-full cursor-pointer items-center gap-1.5 rounded-(--radius-sm) px-2 py-1 text-left type-caption text-muted-soft outline-none hover:bg-floor-hover focus-visible:outline-2 focus-visible:outline-focus-ring"
        >
          <FolderGit2Icon size={13} aria-hidden className="shrink-0" />
          <span className="min-w-0 truncate">
            {shared.outsideCount}{' '}
            {shared.outsideCount === 1 ? 'worktree' : 'worktrees'} outside Loop
          </span>
          <span className="ml-auto shrink-0 font-medium text-body-strong group-hover:text-ink">
            Manage
          </span>
        </button>
      ) : null}
      {finishedEntries.length > 0 && (
        // The hairline stays at full strength; only what's under it fades, so it matches the sidebar's other dividers. It
        // runs out to the column's left edge like theirs, but stops at the list's scrollbar lane on the right.
        <div className="mt-2 -ml-2 border-t border-hairline-soft pt-1 pl-2">
          <div className="opacity-[0.72] transition-opacity duration-(--duration-fast) ease-(--ease-out) hover:opacity-100 focus-within:opacity-100 motion-reduce:transition-none dark:opacity-[0.52] dark:hover:opacity-[0.92] dark:focus-within:opacity-[0.92]">
            <SidebarFoldRow>
              <SidebarFold
                open={finishedOpen}
                count={finishedEntries.length}
                onClick={() => setFolded(finishedKey, !finishedOpen)}
              >
                Closed
              </SidebarFold>
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <SidebarAction
                      title="Closed worktrees actions"
                      aria-label="Closed worktrees actions"
                    />
                  }
                >
                  <MoreIcon size={14} />
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  sideOffset={6}
                  className="min-w-44"
                >
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={cleanupAllFinished}
                  >
                    <TrashIcon size={13} />
                    Delete all
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarFoldRow>
            {shownFinishedEntries.length > 0 && (
              <div>
                {shownFinishedEntries.map(({w, info}) =>
                  renderWorktree(w, info),
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/**
 * Cloud before it's set up: one row, whose new thread opens the page that sets it up (or, while it's being set up,
 * the setup thread).
 */
export function CloudSetupPlace({
  shared,
  cloudAvailable,
  onOpenCloudSettings,
}: {
  shared: PlaceShared;
  /** A cloud provider is connected, so a thread can set Cloud up. */
  cloudAvailable: boolean;
  onOpenCloudSettings?: () => void;
}): ReactNode {
  const {project, threads, placeOf} = shared;
  const cloudState = project.cloud?.state ?? null;
  // While it's being set up, the setup thread is the one to watch.
  const cloudNewThread = () =>
    project.cloud?.setupThreadId
      ? void host.openThread(project.cloud.setupThreadId)
      : cloudAvailable
        ? void host.newThread(project.id, undefined, 'cloud')
        : onOpenCloudSettings?.();

  const cloudMain = threads.filter(
    t => t.placement === 'cloud' && t.worktreeId === null,
  );

  return (
    <div>
      <PlaceHeader
        kind="cloud"
        name="Cloud"
        tooltip={[
          "Cloud · the workspace's cloud machine",
          cloudState === 'setting-up'
            ? 'Being set up: a thread is getting the machine ready.'
            : cloudAvailable
              ? 'Not set up yet. Start a thread here to set it up.'
              : 'Not set up yet: connect a cloud provider in Settings → Cloud.',
        ].join('\n')}
        branch={
          <span className={cn(BRANCH_LINE, 'text-muted-soft')}>
            {cloudState === 'setting-up' && (
              <SpinnerIcon size={10} className="shrink-0" />
            )}
            <span className="min-w-0 truncate">
              {cloudState === 'setting-up' ? 'Setting up…' : 'Not set up'}
            </span>
          </span>
        }
        {...placeOf('cloud', cloudMain)}
        base={null}
        merged={false}
        onNewThread={cloudNewThread}
        menu={
          <DropdownMenuItem
            disabled={!onOpenCloudSettings}
            onClick={() => onOpenCloudSettings?.()}
          >
            <CloudIcon size={13} />
            Cloud settings
          </DropdownMenuItem>
        }
      />
    </div>
  );
}

/** Hover tooltip for a place row: shows the full branch name, and calls out the display name when it differs. */
function BranchTooltip({
  displayName,
  branch,
  repos,
}: {
  displayName: string;
  branch: string | null;
  repos?: Array<{name: string; branch: string | null}>;
}): ReactNode {
  if (repos && repos.length > 1) {
    return (
      <>
        <span className="font-medium text-ink">{displayName}</span>
        <span className="flex flex-col gap-0.5">
          {repos.map(r => (
            <span
              key={r.name}
              className="flex items-center gap-1.5 text-[11px] leading-3.5"
            >
              <span className="text-muted-soft">{r.name}</span>
              <span className="font-mono text-ink">
                {r.branch ?? 'detached HEAD'}
              </span>
            </span>
          ))}
        </span>
      </>
    );
  }

  const branchText = branch ?? 'detached HEAD';
  const renamed = Boolean(branch && displayName !== branch);

  return renamed ? (
    <>
      <span className="font-medium text-ink">{displayName}</span>
      <span className="flex items-center gap-1.5 text-[11px] leading-4 text-muted-soft">
        <span className="shrink-0">Branch</span>
        <span className="flex items-center gap-1 font-mono text-[11.5px] text-ink">
          <GitBranchIcon size={11} className="shrink-0 text-muted-soft" />
          <span className="break-all">{branchText}</span>
        </span>
      </span>
    </>
  ) : (
    <span className="flex items-center gap-1.5 font-mono text-[11.5px] leading-4 text-ink">
      <GitBranchIcon size={11} className="shrink-0 text-muted-soft" />
      <span className="break-all">{branchText}</span>
    </span>
  );
}

/**
 * A worktree's branches, only when its repositories are on different ones: a line each. Otherwise nothing, so the
 * header stays on one line like Local's; the branch and where it came from are in the tooltip and under the composer.
 */
function worktreeBranch(w: Worktree): ReactNode {
  if (new Set(w.repos.map(r => r.branch)).size > 1)
    return (
      <div className="flex min-w-0 flex-col">
        {w.repos.map(r => (
          <span
            key={r.path}
            className={cn(BRANCH_LINE, 'text-muted-soft')}
            title={`${repoName(r)}: on ${r.branch}${r.baseBranch ? `, made from ${r.baseBranch}` : ''}`}
          >
            <span className="shrink-0">{repoName(r)}</span>
            <span className="min-w-0 truncate text-muted-ink">{r.branch}</span>
          </span>
        ))}
      </div>
    );

  return null;
}

/** What a worktree being made or removed says while another goes first. */
const WAITING_LINE = 'Starts once the worktree before it is done';
const BIG_CHECKOUT = 'A big checkout can take a little while.';

/** A worktree being made, in place of its branch line: a spinner, with what's happening on hover. */
function CreatingLine({
  creating,
  waiting,
}: {
  creating: Creating;
  /** Another worktree is being made or removed first. */
  waiting: boolean;
}) {
  const {name, branch, from, placement} = creating;
  let checkout = 'Cutting a new branch';
  if (branch)
    checkout = from
      ? `Cutting ${branch} from ${from}`
      : `Checking out ${branch}`;

  return (
    <ActivityLine
      text={waiting ? 'Waiting…' : 'Creating…'}
      title={`Creating ${name}`}
      waiting={waiting}
      lines={[
        ...(waiting ? [WAITING_LINE] : []),
        checkout,
        `Making its folder${placement === 'cloud' ? ' on Cloud' : ''}`,
      ]}
      note={BIG_CHECKOUT}
    />
  );
}

/** A worktree being removed, in place of its branch line: a spinner, with what's happening on hover. */
function RemovingLine({
  name,
  branch,
  folders,
  threads,
  cloud,
  waiting,
}: {
  name: string;
  branch: string;
  folders: number;
  threads: number;
  cloud: boolean;
  /** Another worktree is being made or removed first. */
  waiting: boolean;
}) {
  const steps = [
    `Deleting its ${folders > 1 ? `${folders} folders` : 'folder'}${cloud ? ' from Cloud' : ''}`,
    `Deleting the ${branch} branch, unless it has unmerged work`,
    ...(threads
      ? [`Archiving its ${threads === 1 ? 'thread' : `${threads} threads`}`]
      : []),
  ];

  return (
    <ActivityLine
      text={waiting ? 'Waiting…' : 'Removing…'}
      title={`Removing ${name}`}
      waiting={waiting}
      lines={[...(waiting ? [WAITING_LINE] : []), ...steps]}
      note={BIG_CHECKOUT}
    />
  );
}

/** Something to fix in a project's layout, under the place it concerns, with the one action that fixes it. */
function RepairCard({
  text,
  action,
  disabled,
  onRun,
}: {
  text: string;
  action: string;
  disabled: boolean;
  onRun: () => void;
}) {
  return (
    <div className="my-1 mr-1 ml-[26px] rounded-(--radius-sm) border border-hairline-soft bg-surface-card px-2 py-1.5 type-caption text-body-strong">
      <p>{text}</p>
      <button
        type="button"
        disabled={disabled}
        onClick={onRun}
        className="mt-1.5 cursor-pointer rounded-(--radius-xs) border border-hairline-soft bg-surface px-2 py-0.5 text-ink transition-colors hover:bg-hairline-soft disabled:cursor-default disabled:opacity-50"
      >
        {action}
      </button>
    </div>
  );
}
