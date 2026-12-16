import type {Project, Workspace} from '@n8n-loop/protocol/host-api/types';
import type {ReactNode} from 'react';
import {useMemo} from 'react';

import {ChevronLeftIcon} from '@/components/icons';
import {type ProjectTabId, useProjectTabs} from '@/features/projects';
import {type SettingsTabId, useSettingsTabs} from '@/features/settings';
import type {Place} from '@/lib/places';

import {HiddenPlaces, HomeColumn, ProjectColumn} from './project-column';
import {
  SidebarFrame,
  SidebarLabel,
  SidebarMeta,
  SidebarNav,
  SidebarRow,
  SidebarRowMain,
  SidebarScroll,
  SidebarSection,
  SidebarTop,
} from './sidebar-parts';
import type {ColumnSection} from './use-sidebar-section';

/**
 * The project column, the second layer right of the app rail. It lists what the rail picked (Home's recent threads,
 * or one project's threads and worktrees) unless a page takes it over with its own navigation: Settings, Memory, a
 * project's settings, the context details, a code review, or Bots, which lists the bots.
 */
export function Sidebar({
  workspace,
  section,
  currentProjectId,
  onNewThread,
  onEditProject,
  settingsTab,
  onSettingsTab,
  todosNav,
  railNav,
  botsSection,
  projectTab,
  projectName,
  onProjectTab,
  onCloseProject,
  contextView,
  changesView,
  usage,
  onOpenThread,
  onOpenConflicts,
  onOpenTerminal,
  onOpenCloudSettings,
}: {
  /** What the rail picked: Home or a project. */
  section: ColumnSection;
  /** The workspace as the column shows it: no thread or project marked open while a page covers the thread. */
  workspace: Workspace;
  /** The project the app is in, which Home's New thread starts in and whose worktrees stay mounted under Home. */
  currentProjectId: string | null;
  /** Home's New thread: a thread in the current project, where the user is in it. */
  onNewThread?: () => void;
  onEditProject: (project: Project, tab?: ProjectTabId) => void;
  /** Non-null while settings is open; the sidebar then shows settings navigation. */
  settingsTab: SettingsTabId | null;
  onSettingsTab: (tab: SettingsTabId) => void;
  /** Non-null while the Tasks page is open; the sidebar then shows its views and sources. */
  todosNav?: ReactNode;
  /** Navigation shared with the mobile sheet for Memory and Scratchpad. */
  railNav?: {title: string; content: ReactNode} | null;
  /** The collapsible, resizable Bots section rendered at the bottom of the sidebar. */
  botsSection?: ReactNode;
  /** Non-null while an existing project is being edited; the sidebar then shows its sections. */
  projectTab: ProjectTabId | null;
  projectName: string;
  onProjectTab: (tab: ProjectTabId) => void;
  onCloseProject: () => void;
  /** Non-null while the context details page is open; the sidebar then lists the thread's user messages. */
  contextView: {
    /**
     * `observations`: set on a turn where the model got a fresh observation log in place of the earlier messages.
     * `window`: how full the context window was at the turn's last call, already formatted (e.g. "45K").
     */
    turns: {
      text: string;
      window: string | null;
      observations?: {
        tokens: string | null;
        first: boolean;
        midTurn: boolean;
      } | null;
    }[];
    selected: number;
    onSelect: (index: number) => void;
    onClose: () => void;
  } | null;
  /** Non-null while the code review is open; the sidebar then shows the changed files. */
  changesView: {files: ReactNode; onClose: () => void} | null;
  /** The spend-at-a-glance card, pinned to the bottom below the threads. */
  usage?: ReactNode;
  /** A thread was clicked, even the one already open, e.g. to leave a page shown over it. */
  onOpenThread?: () => void;
  /** Opens the page to resolve a checkout's conflicts by hand. */
  onOpenConflicts?: (place: Place) => void;
  /** Goes to a place (Local, or a worktree) and brings a terminal tab there to the front. */
  onOpenTerminal?: (place: Place) => void;
  /** Opens Settings → Cloud, from a project's Cloud place. */
  onOpenCloudSettings?: () => void;
}) {
  const {projectById, liveThreads} = useMemo(
    () => ({
      projectById: new Map(workspace.projects.map(p => [p.id, p])),
      liveThreads: workspace.threads.filter(t => !t.archivedAt),
    }),
    [workspace.projects, workspace.threads],
  );

  const settingsTabs = useSettingsTabs();
  const projectTabs = useProjectTabs();

  if (changesView) {
    return (
      <SidebarFrame>
        <SidebarTop title="Review" />
        <div className="shrink-0 px-2 pb-2">
          <SidebarNav onClick={changesView.onClose}>
            <ChevronLeftIcon size={14} />
            Back to chat
          </SidebarNav>
        </div>
        <SidebarScroll>{changesView.files}</SidebarScroll>
      </SidebarFrame>
    );
  }

  if (contextView) {
    return (
      <SidebarFrame>
        <SidebarTop title="Context" />
        <div className="shrink-0 px-2 pb-2">
          <SidebarNav onClick={contextView.onClose}>
            <ChevronLeftIcon size={14} />
            Back to chat
          </SidebarNav>
        </div>
        <SidebarScroll>
          <SidebarSection>Messages</SidebarSection>
          {/* A rail down the left: a dot per message, a hollow green node where an observation log took over. */}
          <div className="relative flex flex-col gap-px">
            <span
              aria-hidden
              className="pointer-events-none absolute top-3.5 bottom-3.5 left-3.5 w-px -translate-x-1/2 bg-hairline/70"
            />
            {contextView.turns.map((t, i) => (
              // Turns have no ids and never reorder
              <div key={i}>
                {t.observations && (
                  <div
                    className="flex h-6 items-center gap-1.5 px-2 type-caption whitespace-nowrap text-[#2f7346] tabular-nums dark:text-[#3c8f55]"
                    title={
                      (t.observations.first
                        ? 'From here the model got observations in place of the earlier messages'
                        : 'The observation log was brought up to date and swapped in for the messages since the last one') +
                      (t.observations.midTurn
                        ? '. It happened partway through this message, after some calls had run on the full history.'
                        : '.')
                    }
                  >
                    <span className="relative flex w-3 shrink-0 justify-center">
                      <i className="size-1.5 rounded-full border border-[#3c8f55]/80 bg-surface-soft" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {t.observations.first ? 'Memory' : 'Memory saved'}
                    </span>
                    {t.observations.tokens && (
                      <span className="dark:text-[#3c8f55]/70">
                        {t.observations.tokens}
                      </span>
                    )}
                  </div>
                )}
                <SidebarRow active={contextView.selected === i}>
                  <SidebarRowMain
                    onClick={() => contextView.onSelect(i)}
                    aria-current={
                      contextView.selected === i ? 'page' : undefined
                    }
                    title={
                      t.window ? `${t.text}\n${t.window} in the window` : t.text
                    }
                  >
                    <span className="relative flex w-3 shrink-0 justify-center">
                      <i className="size-1.5 rounded-full bg-muted-soft/60" />
                    </span>
                    <SidebarLabel>{t.text || '(empty message)'}</SidebarLabel>
                    <SidebarMeta>{t.window ?? '—'}</SidebarMeta>
                  </SidebarRowMain>
                </SidebarRow>
              </div>
            ))}
          </div>
        </SidebarScroll>
      </SidebarFrame>
    );
  }

  if (todosNav) {
    return (
      <SidebarFrame>
        <SidebarTop title="Tasks" />
        <SidebarScroll>{todosNav}</SidebarScroll>
      </SidebarFrame>
    );
  }

  if (railNav) {
    return (
      <SidebarFrame>
        <SidebarTop title={railNav.title} />
        <SidebarScroll>{railNav.content}</SidebarScroll>
      </SidebarFrame>
    );
  }

  if (settingsTab) {
    return (
      <SidebarFrame>
        <SidebarTop title="Settings" />
        <SidebarScroll className="pt-0.5">
          <div className="flex flex-col gap-0.5">
            {settingsTabs.map(t => (
              <SidebarNav
                key={t.id}
                active={settingsTab === t.id}
                onClick={() => onSettingsTab(t.id)}
                aria-current={settingsTab === t.id ? 'page' : undefined}
              >
                <t.icon size={14} />
                {t.label}
              </SidebarNav>
            ))}
          </div>
        </SidebarScroll>
      </SidebarFrame>
    );
  }

  if (projectTab) {
    return (
      <SidebarFrame>
        <SidebarTop title={projectName} />
        <div className="shrink-0 px-2 pb-2">
          <SidebarNav onClick={onCloseProject}>
            <ChevronLeftIcon size={14} />
            Back
          </SidebarNav>
        </div>
        <SidebarScroll>
          <div className="flex flex-col gap-0.5">
            {projectTabs.map(t => (
              <SidebarNav
                key={t.id}
                active={projectTab === t.id}
                onClick={() => onProjectTab(t.id)}
                aria-current={projectTab === t.id ? 'page' : undefined}
              >
                <t.icon size={14} />
                {t.label}
              </SidebarNav>
            ))}
          </div>
        </SidebarScroll>
      </SidebarFrame>
    );
  }

  const footer = usage && (
    <div className="shrink-0 border-t border-hairline-soft p-2">{usage}</div>
  );

  const shownProject =
    section.kind === 'project' ? projectById.get(section.projectId) : undefined;

  const currentProject = currentProjectId
    ? projectById.get(currentProjectId)
    : undefined;

  return (
    <SidebarFrame>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {shownProject ? (
          <ProjectColumn
            key={shownProject.id}
            project={shownProject}
            workspace={workspace}
            onEditProject={onEditProject}
            onOpenThread={onOpenThread}
            onOpenConflicts={onOpenConflicts}
            onOpenTerminal={onOpenTerminal}
            onOpenCloudSettings={onOpenCloudSettings}
          />
        ) : (
          <>
            <HomeColumn
              workspace={workspace}
              projectById={projectById}
              threads={liveThreads}
              onNewThread={currentProject ? onNewThread : undefined}
              onOpenThread={onOpenThread}
            />
            {currentProject && (
              <HiddenPlaces
                key={currentProject.id}
                project={currentProject}
                workspace={workspace}
              />
            )}
          </>
        )}
      </div>
      {botsSection}
      {footer}
    </SidebarFrame>
  );
}
