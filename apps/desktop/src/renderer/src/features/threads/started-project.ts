import type {AppProposal} from '@n8n-werk/protocol';

type ThreadProposal = Extract<AppProposal, {domain: 'thread'}>;

/** A workspace project as far as naming it goes. */
export interface NamedProject {
  id: string;
  name: string;
}

/**
 * The project a started thread or sent message is in, by its name now: the proposal saved the name it had then, so a
 * rename or thread move since would leave the card naming the old one. Falls back to that saved name without the
 * workspace's projects, or once the project is gone.
 */
export function projectNameOf(
  p: ThreadProposal,
  projects: readonly NamedProject[] | null,
  currentProjectId?: string,
): string | undefined {
  const projectId = currentProjectId ?? p.projectId;

  return (
    projects?.find(x => x.id === projectId)?.name ??
    p.places.find(
      x =>
        x.projectId === projectId &&
        x.worktreeId === p.worktreeId &&
        x.placement === p.placement,
    )?.projectName ??
    p.places.find(x => x.projectId === projectId)?.projectName ??
    p.places.find(
      x =>
        x.projectId === p.projectId &&
        x.worktreeId === p.worktreeId &&
        x.placement === p.placement,
    )?.projectName ??
    p.places.find(x => x.projectId === p.projectId)?.projectName
  );
}
