import {SELECTION_ID} from './workspace-file';
import type {WorkspaceRecords} from './workspace-records';

const SELECTION_HINT = {kind: 'selection', ids: [SELECTION_ID]} as const;

/**
 * What's open: the project, and a thread in it or the blank one with where it will work. Kept in workspace.json, but
 * each running copy of the app keeps its own across another copy's saves (see WorkspaceRecords.refresh).
 */
export class SelectionState {
  constructor(
    private readonly file: WorkspaceRecords,
    private readonly defaultPlacement: 'local' | 'cloud' = 'local',
  ) {}

  get workspaceId(): string | null {
    return this.file.data.activeWorkspaceId;
  }

  get threadId(): string | null {
    return this.file.data.activeThreadId;
  }

  /** The worktree a blank thread will be created in, or null for Local. */
  get draftWorktreeId(): string | null {
    return this.file.data.draftWorktreeId ?? null;
  }

  /** Where a blank thread will run. */
  get draftPlacement(): 'local' | 'cloud' {
    return this.file.data.draftPlacement ?? this.defaultPlacement;
  }

  /** The thread the blank one will be a sub-thread of, or null for a thread of its own. */
  get draftParentId(): string | null {
    return this.file.data.draftParentId ?? null;
  }

  get draftGroupId(): string | undefined {
    return this.file.data.draftGroupId;
  }

  /** Whether the project's Overview is open: no thread, not even a blank one. */
  get overview(): boolean {
    return Boolean(this.file.data.overview);
  }

  /** Whether the project's Board is open: no thread, not even a blank one. */
  get board(): boolean {
    return Boolean(this.file.data.board);
  }

  /** Opens a project's Overview, closing its thread without starting a blank one. */
  setOverview(workspaceId: string): void {
    this.file.refresh();
    const {data} = this.file;
    data.activeWorkspaceId = workspaceId;
    data.activeThreadId = null;
    data.draftWorktreeId = null;
    data.draftPlacement = null;
    data.draftParentId = null;
    data.overview = true;
    data.board = null;
    this.check();
    this.file.save(SELECTION_HINT);
  }

  /** Opens a project's Board, closing its thread without starting a blank one. */
  setBoard(workspaceId: string): void {
    this.file.refresh();
    const {data} = this.file;
    data.activeWorkspaceId = workspaceId;
    data.activeThreadId = null;
    data.draftWorktreeId = null;
    data.draftPlacement = null;
    data.draftParentId = null;
    data.overview = null;
    data.board = true;
    this.check();
    this.file.save(SELECTION_HINT);
  }

  /**
   * Opens a project, and a thread in it or a blank one, which works in `worktreeId` (default: Local), as a sub-thread
   * of `parentId` when given.
   */
  set(
    workspaceId: string | null,
    threadId: string | null,
    worktreeId: string | null = null,
    placement: 'local' | 'cloud' = this.defaultPlacement,
    parentId: string | null = null,
    groupId?: string,
  ): void {
    this.file.refresh();
    const {data} = this.file;
    data.activeWorkspaceId = workspaceId;
    data.activeThreadId = threadId;
    data.draftGroupId = groupId === 'default' ? undefined : groupId;
    data.draftWorktreeId = threadId ? null : worktreeId;
    data.draftPlacement = !threadId && placement === 'cloud' ? 'cloud' : null;
    data.draftParentId = threadId ? null : parentId;
    data.overview = null;
    data.board = null;
    this.check();
    this.file.save(SELECTION_HINT);
  }

  /** Closes the thread, unsaved, when it's the open one. */
  closeThread(id: string): void {
    if (this.file.data.activeThreadId === id)
      this.file.data.activeThreadId = null;
  }

  /** Opens another project, unsaved, when `id` was the open one. */
  closeWorkspace(id: string): void {
    const {data} = this.file;

    if (data.activeWorkspaceId === id) {
      data.activeWorkspaceId = data.workspaces[0]?.id ?? null;
      data.draftGroupId = undefined;
      data.overview = null;
      data.board = null;
    }
  }

  /** Lets go of what no longer exists: a removed project, thread or worktree. Unsaved. */
  check(): void {
    const {data} = this.file;
    const project = (id: string | null) =>
      data.workspaces.find(p => p.id === id);

    if (!project(data.activeWorkspaceId)) {
      data.activeWorkspaceId = data.workspaces[0]?.id ?? null;
      data.draftGroupId = undefined;
    }

    if (
      data.threads.find(t => t.id === data.activeThreadId)?.workspaceId !==
      data.activeWorkspaceId
    )
      data.activeThreadId = null;
    const draft = data.draftWorktreeId;

    if (
      draft &&
      (data.activeThreadId ||
        !project(data.activeWorkspaceId)?.worktrees?.some(w => w.id === draft))
    ) {
      data.draftWorktreeId = null;
    }

    if (data.activeThreadId) data.draftPlacement = null;

    if (
      data.draftGroupId &&
      (data.activeThreadId ||
        draft ||
        data.overview ||
        data.board ||
        !project(data.activeWorkspaceId)?.groups?.some(
          g => g.id === data.draftGroupId,
        ))
    )
      data.draftGroupId = undefined;

    const parent = data.draftParentId;

    if (
      parent &&
      (data.activeThreadId ||
        data.threads.find(t => t.id === parent)?.workspaceId !==
          data.activeWorkspaceId)
    ) {
      data.draftParentId = null;
    }

    if (data.activeThreadId || !data.activeWorkspaceId) {
      data.overview = null;
      data.board = null;
    } else if (data.overview && data.board) {
      data.board = null;
    }
  }
}
