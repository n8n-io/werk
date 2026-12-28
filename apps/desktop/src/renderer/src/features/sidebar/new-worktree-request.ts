import type {WorkspaceGroup} from '@n8n-werk/protocol/host-api/types';

type OpenWorktree = (group?: WorkspaceGroup) => void;

/**
 * Starting a worktree from outside the sidebar, e.g. the command palette. The dialog and what follows it (the busy
 * state, the notice, refreshing the places) belong to the project's places in the sidebar, so each git project
 * registers how to open its dialog here, and others ask for it by project.
 */
const openers = new Map<string, OpenWorktree>();

/** Called by a git project's places; returns the function that takes it back. */
export function registerNewWorktree(
  workspaceId: string,
  open: OpenWorktree,
): () => void {
  openers.set(workspaceId, open);

  return () => {
    if (openers.get(workspaceId) === open) openers.delete(workspaceId);
  };
}

/** Whether the project can start a worktree now: it's a git repository whose places are in the sidebar. */
export function canNewWorktree(workspaceId: string): boolean {
  return openers.has(workspaceId);
}

/** Opens the project's new worktree dialog; false when it has none. */
export function requestNewWorktree(
  workspaceId: string,
  group?: WorkspaceGroup,
): boolean {
  const open = openers.get(workspaceId);
  open?.(group);

  return Boolean(open);
}

const managerOpeners = new Map<string, () => void>();

/** Called by a git project's places; returns the function that takes it back. */
export function registerManageWorktrees(
  workspaceId: string,
  open: () => void,
): () => void {
  managerOpeners.set(workspaceId, open);

  return () => {
    if (managerOpeners.get(workspaceId) === open)
      managerOpeners.delete(workspaceId);
  };
}

/** Whether the project can open the worktree manager: it's a git repository or has worktrees. */
export function canManageWorktrees(workspaceId: string): boolean {
  return managerOpeners.has(workspaceId);
}

/** Opens the project's worktree manager dialog; false when it has none. */
export function requestManageWorktrees(workspaceId: string): boolean {
  const open = managerOpeners.get(workspaceId);
  open?.();

  return Boolean(open);
}
