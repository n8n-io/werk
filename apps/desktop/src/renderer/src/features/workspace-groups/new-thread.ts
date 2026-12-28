import type {
  Placement,
  Workspace,
  ThreadSummary,
  WorkspaceGroup,
} from '@n8n-werk/protocol/host-api/types';

import {startsInNewWorktree} from '@/features/composer/fresh-worktree';
import {getHiddenWorktrees} from '@/features/sidebar/hidden-worktrees';
import {
  canNewWorktree,
  requestManageWorktrees,
  requestNewWorktree,
} from '@/features/sidebar/new-worktree-request';
import {
  groupPlaces,
  groupThreadWorktree,
} from '@/features/sidebar/project-places';
import {host} from '@/lib/host';
import {dismissNotice, showNotice} from '@/lib/notify';
import {viewState} from '@/lib/view-state';

import {lastThreadKey} from './state';

/**
 * Starts a blank thread in a project other than Default. Set to start in a new worktree, it opens the project's blank
 * page, whose first message makes one there. Otherwise it starts in one of the project's worktrees, as the main
 * checkout belongs to Default; with none, it says to make one first and returns false.
 */
export function newGroupThread(
  project: Workspace,
  group: WorkspaceGroup,
  threads: readonly ThreadSummary[],
  placement: Placement,
  placements: readonly Placement[],
  plain: boolean,
): boolean {
  if (plain || startsInNewWorktree()) {
    void host
      .newThread(project.id, null, placement, null, group.id)
      .catch(() => {});

    return true;
  }

  const hidden = getHiddenWorktrees(project.id);
  const groupWorktrees = groupPlaces(project, [], group).visibleWorktrees;
  const visibleWorktrees = groupWorktrees.filter(w => !hidden.has(w.id));
  const worktree = groupThreadWorktree(
    visibleWorktrees,
    threads,
    viewState.get(lastThreadKey(project.id, group.id)),
    placement,
    placements,
  );

  if (worktree) {
    void host
      .newThread(project.id, worktree.id, worktree.placement)
      .catch(() => {});

    return true;
  }

  const allHidden = groupWorktrees.length > 0 && visibleWorktrees.length === 0;
  const actions = [
    ...(allHidden
      ? [
          {
            label: 'Manage worktrees…',
            primary: true,
            onClick: () => {
              dismissNotice(id);
              requestManageWorktrees(project.id);
            },
          },
        ]
      : []),
    ...(canNewWorktree(project.id)
      ? [
          {
            label: 'New worktree…',
            primary: !allHidden,
            onClick: () => {
              dismissNotice(id);
              requestNewWorktree(project.id);
            },
          },
        ]
      : []),
  ];

  const id = showNotice({
    id: `no-worktree:${project.id}:${group.id}`,
    tone: 'info',
    title: allHidden
      ? `All worktrees in ${group.name} are hidden`
      : `${group.name} has no worktree yet`,
    lines: [
      allHidden
        ? 'Restore a hidden worktree from Manage worktrees, or create a new one.'
        : 'Create a worktree to start a thread in this project.',
    ],
    actions: actions.length ? actions : undefined,
  });

  return false;
}
