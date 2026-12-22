import type {AppContext} from '../app-context';
import type {ThreadMeta} from '../stores/workspace/types';
import {projectsEnabled} from './projects-flag';

/**
 * Whether a thread sits in a project (`WorkspaceGroup`): with its worktree when it works in one, else by its own
 * mark, as a thread in a plain folder or in a Git workspace's main checkout carries it.
 */
export function threadInGroup(
  t: Pick<ThreadMeta, 'worktreeId' | 'workspaceGroupId'>,
  groupId: string,
  worktreeIds: {has(id: string): boolean},
): boolean {
  return t.worktreeId
    ? worktreeIds.has(t.worktreeId)
    : (t.workspaceGroupId ?? 'default') === groupId;
}

/**
 * The one rule for which threads a project's Orchestrator and readers may list, read and message: the user's own
 * live threads in the project. Never an archived, private, review, automation, bot-started or cloud-hidden thread,
 * an Orchestrator's conversation, or a thread of another project or workspace.
 */
export function isProjectMember(
  ctx: Pick<AppContext, 'cloudHidden'>,
  t: ThreadMeta,
  scope: {
    projectId: string;
    groupId: string;
    /** The project's worktrees, as the caller counts them (e.g. without cloud-hidden ones). */
    worktreeIds: {has(id: string): boolean};
  },
): boolean {
  return (
    t.projectId === scope.projectId &&
    !t.orchestratorGroupId &&
    !t.archivedAt &&
    !t.privateTo &&
    !t.fromBot &&
    !t.automationId &&
    !t.reviewOf &&
    !ctx.cloudHidden(t) &&
    threadInGroup(t, scope.groupId, scope.worktreeIds)
  );
}

/**
 * The named project an Orchestrator's conversation runs, while both are live: undefined for any other thread, an
 * archived one (unless `includeArchived`), or one whose project is gone.
 */
export function orchestratorGroup(
  ctx: Pick<AppContext, 'store' | 'bots' | 'settings'>,
  threadId: string,
  includeArchived = false,
) {
  if (!projectsEnabled(ctx)) return;
  const t = ctx.store.thread(threadId);
  const groupId = t?.orchestratorGroupId;
  if (
    !groupId ||
    groupId === 'default' ||
    (!includeArchived && t.archivedAt) ||
    t.worktreeId ||
    t.privateTo ||
    t.automationId ||
    t.reviewOf ||
    t.fromBot ||
    ctx.bots.ofProject(t.projectId)
  )
    return;

  const project = ctx.store.project(t.projectId);
  const group = project?.groups?.find(g => g.id === groupId);

  return project && group && {project, group};
}
