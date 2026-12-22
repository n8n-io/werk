import type {Project, WorkspaceGroup} from '@n8n-werk/protocol/host-api/types';
import {
  ChevronDownIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  GitBranchPlusIcon,
  InfoIcon,
  PlusIcon,
  Trash2Icon,
  WorkflowIcon,
} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {MoreIcon} from '@/components/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {DeleteProject} from '@/features/workspace-groups/delete-project';
import {openGroupPage, selectGroup} from '@/features/workspace-groups/state';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {showNotice} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {requestNewWorktree} from './new-worktree-request';
import {ProjectDropZone} from './project-drop-zone';
import type {groupPlaces} from './project-places';
import {SidebarAction} from './sidebar-parts';

export type FolderSection = {group: WorkspaceGroup} & ReturnType<
  typeof groupPlaces
>;

export interface FolderState {
  folds: ReadonlySet<string>;
  setFolded: (key: string, folded: boolean) => void;
  reveal: (id: string) => void;
}

export function ProjectFolders({
  project,
  sections,
  group,
  folders,
  orchestratorGroupId,
  onOpenThread,
  canWorktree = false,
  creating = [],
  onNewThread,
  children,
}: {
  project: Project;
  sections: FolderSection[];
  group: WorkspaceGroup;
  folders: FolderState;
  orchestratorGroupId?: string | null;
  onOpenThread?: () => void;
  canWorktree?: boolean;
  creating?: readonly {groupId?: string}[];
  onNewThread?: (group: WorkspaceGroup) => void;
  children: (section: FolderSection) => ReactNode;
}): ReactNode {
  return (
    <ProjectDropZone
      threadGroups={onNewThread ? sections.map(s => s.group) : undefined}
      project={project}
      onReveal={folders.reveal}
    >
      {sections.map(section => {
        const id = section.group.id;
        const key = 'group:' + id;
        const open = !folders.folds.has(key);

        return (
          <ProjectFolder
            key={id}
            project={project}
            section={section}
            active={group.id === id}
            orchestrating={orchestratorGroupId === id}
            onOpenThread={onOpenThread}
            open={open}
            onToggle={() => folders.setFolded(key, open)}
            onReveal={() => folders.reveal(id)}
            onNewThread={onNewThread}
            canCreate={canWorktree}
            creating={creating.some(c => c.groupId === id)}
          >
            {open && children(section)}
          </ProjectFolder>
        );
      })}
      <button
        type="button"
        onClick={() => openGroupPage(project.id, true)}
        className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-(--radius-sm) px-1.5 type-small text-muted-soft transition-colors duration-(--duration-fast) hover:bg-floor-hover hover:text-ink"
      >
        <PlusIcon size={14} />
        New project
      </button>
    </ProjectDropZone>
  );
}

function ProjectFolder({
  onNewThread,
  project,
  section,
  active,
  orchestrating,
  onOpenThread,
  open,
  onToggle,
  onReveal,
  canCreate,
  creating,
  children,
}: {
  project: Project;
  onNewThread?: (group: WorkspaceGroup) => void;
  section: FolderSection;
  active: boolean;
  orchestrating: boolean;
  onOpenThread?: () => void;
  open: boolean;
  onToggle: () => void;
  onReveal: () => void;
  canCreate: boolean;
  creating: boolean;
  children: ReactNode;
}): ReactNode {
  const [deleting, setDeleting] = useState(false);
  const {group, visibleWorktrees, visibleThreads} = section;
  const count = onNewThread ? visibleThreads.length : visibleWorktrees.length;
  const unit = onNewThread ? 'thread' : 'worktree';
  const action = onNewThread ? 'New thread' : 'New worktree';
  const waiting = visibleThreads.filter(t => t.status === 'waiting').length;

  const openOrchestrator = () => {
    onOpenThread?.();
    void host.openProjectOrchestrator(project.id, group.id).catch(err => {
      showNotice({
        tone: 'error',
        title: "Couldn't open the orchestrator",
        lines: [ipcErrorMessage(err)],
      });
    });
  };

  const details = () => {
    onReveal();
    selectGroup(project.id, group.id);
    openGroupPage(project.id);
  };

  const add = () => {
    onReveal();
    if (onNewThread) onNewThread(group);
    else requestNewWorktree(project.id, group);
  };

  const Folder = open ? FolderOpenIcon : FolderIcon;

  return (
    <section data-project-group={group.id} className="rounded-md">
      <div
        className={cn(
          'group/head flex items-center gap-0.5 pr-1 rounded-(--radius-sm) transition-colors duration-(--duration-fast) hover:bg-floor-hover has-data-popup-open:bg-floor-hover h-7',
          active && 'bg-selected/60 text-ink',
        )}
      >
        <button
          type="button"
          aria-label={(open ? 'Collapse ' : 'Expand ') + group.name}
          aria-expanded={open}
          onClick={onToggle}
          className="flex shrink-0 items-center justify-center pl-1.5 pr-1 h-full cursor-pointer text-muted-soft hover:text-ink"
        >
          <ChevronDownIcon
            className={cn(
              'shrink-0 transition-transform duration-(--duration-fast) ease-(--ease-out) motion-reduce:transition-none',
              !open && '-rotate-90',
            )}
            size={13}
          />
        </button>
        <button
          type="button"
          onClick={details}
          className="flex flex-1 items-center min-w-0 h-full gap-1.5 type-small font-medium text-body-strong hover:text-ink cursor-pointer"
        >
          <Folder className="shrink-0" size={14} />
          <span className="truncate">{group.name}</span>
          <span
            title={`${count} ${unit}${count === 1 ? '' : 's'}`}
            className="shrink-0 text-muted-soft font-normal tabular-nums type-caption"
          >
            {count}
          </span>
          {!open && visibleThreads.some(t => t.unread) && (
            <span
              aria-label="Unread threads"
              className="size-1.5 shrink-0 rounded-full bg-unread"
            />
          )}
        </button>
        {(canCreate || onNewThread) && (
          <SidebarAction
            title={action}
            aria-label={action + ' in ' + group.name}
            className="sr-only group-hover/head:not-sr-only group-has-[:focus-visible]/head:not-sr-only"
            onClick={add}
          >
            <PlusIcon size={14} />
          </SidebarAction>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <SidebarAction
                aria-label={'Actions for ' + group.name}
                title="Project actions"
              />
            }
          >
            <MoreIcon size={14} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onClick={details}>
              <InfoIcon size={13} />
              Project details
            </DropdownMenuItem>
            {(canCreate || onNewThread) && (
              <DropdownMenuItem onClick={add}>
                {onNewThread ? (
                  <PlusIcon size={13} />
                ) : (
                  <GitBranchPlusIcon size={13} />
                )}
                {onNewThread ? action : 'New worktree…'}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => openGroupPage(project.id, true)}>
              <FolderPlusIcon size={13} />
              New project
            </DropdownMenuItem>
            {group.id !== 'default' && (
              <DropdownMenuItem onClick={() => setDeleting(true)}>
                <Trash2Icon size={13} />
                Delete project
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div hidden={!open} className="ml-3 border-l border-hairline-soft pl-1">
        {open && group.id !== 'default' && (
          <button
            type="button"
            data-thread-row=""
            aria-current={orchestrating ? 'page' : undefined}
            onClick={openOrchestrator}
            className={cn(
              'flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-(--radius-sm) px-2 type-small font-medium transition-colors duration-(--duration-fast) focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-focus-ring/50',
              orchestrating
                ? 'bg-selected text-ink'
                : 'text-body-strong hover:bg-floor-hover hover:text-ink',
            )}
          >
            <WorkflowIcon size={14} />
            Orchestrator
            {waiting > 0 && (
              <span
                className="ml-auto rounded-full bg-attention-ring px-1.5 type-caption tabular-nums text-attention-ink"
                title="Threads waiting for input"
              >
                {waiting}
              </span>
            )}
          </button>
        )}
        {count === 0 && group.id !== 'default' && !creating && canCreate && (
          <button
            type="button"
            onClick={add}
            className="w-full cursor-pointer rounded-(--radius-sm) px-2 py-1.5 text-left type-caption text-muted-soft transition-colors duration-(--duration-fast) hover:bg-floor-hover hover:text-ink"
          >
            Drop a worktree or create one
          </button>
        )}
        {children}
      </div>
      {deleting && (
        <DeleteProject
          projectId={project.id}
          groupId={group.id}
          onClose={() => setDeleting(false)}
        />
      )}
    </section>
  );
}
