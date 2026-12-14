import type {Bot, BotRoutine} from '@n8n-loop/protocol/host-api/bots';
import type {Project, ThreadSummary} from '@n8n-loop/protocol/host-api/types';
import {
  ArchiveIcon,
  BellIcon,
  BellOffIcon,
  BotIcon,
  ClockIcon,
  Columns3Icon,
  FolderIcon,
  LayoutGridIcon,
  OrbitIcon,
  PlayIcon,
  Settings2Icon,
} from 'lucide-react';
import {useState, type ComponentProps, type ReactNode} from 'react';

import {
  BrainIcon,
  ComposeIcon,
  PlusIcon,
  SettingsIcon,
  TrashIcon,
} from '@/components/icons';
import {Logo} from '@/components/logo';
import {ShareLogo} from '@/components/share-logo';
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu';
import {menuItemDangerClass} from '@/components/ui/menu-styles';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {BotFace, moodOf} from '@/features/bots';
import {
  routineBusyReason,
  routineLine,
  routineScheduleLabel,
} from '@/features/bots/run-routine';
import {SETTINGS_KEY} from '@/features/command-palette/app-commands';
import {useFeatureFlag} from '@/features/feature-flags';
import {MemoryPage} from '@/features/memory';
import {ProjectTile} from '@/features/projects';
import {SettingsPage} from '@/features/settings';
import {NEED_DOT, sideNeed, useProjectSort} from '@/features/sidebar';
import {archiveThreads} from '@/lib/archive';
import {useBranding} from '@/lib/branding';
import {host, local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';
import {cn} from '@/lib/utils';

import {RailAccountButton} from './rail-account';

/**
 * What the rail marks as current: a place in the app, or the project or bot in front. Under Bots, `botId` is the bot
 * whose conversation or settings are open, null on a new bot.
 */
export type RailView =
  | {kind: 'home'}
  | {kind: 'project'; projectId: string}
  | {kind: 'bots'; botId: string | null; creating: boolean}
  | {kind: 'memory'}
  | {kind: 'settings'}
  | {kind: 'none'};

type RailMode = 'projects' | 'bots';

const moveProject = (id: string, index: number) =>
  void host.moveProject(id, index);

/** A bot as the rail shows it: the bot record and its conversation for mood, dots, and right-click actions. */
export interface RailBot {
  bot: Bot;
  thread: ThreadSummary | undefined;
}

/**
 * The app's first layer, left of the column: the active mode's items (every workspace as its icon or every bot as its
 * face, plus a button to add one), then Memory and Settings at the foot. Switching between Workspaces and Bots lives
 * in the sidebar's top switch; while on Memory or Settings the rail keeps whichever mode was active before. Labels
 * show as tooltips. It stays when the column is hidden.
 */
export function AppRail({
  view,
  projects,
  threadsByProject,
  memorySuggestions,
  creatingProject,
  sidebarCollapsed = false,
  onHome,
  onProjects,
  onBots,
  onProject,
  onNewProject,
  onNewThreadInProject,
  onOpenProjectOverview,
  onOpenProjectBoard,
  onEditProject,
  bots,
  onBot,
  onNewBot,
  onBotSettings,
  onToggleBotMute,
  onDeleteBot,
  onRunBotRoutine,
  onMemory,
  onSettings,
  onAccountSettings,
}: {
  view: RailView;
  projects: readonly Project[];
  /** Each project's listed threads, for the dot that says what they need. */
  threadsByProject: ReadonlyMap<string, ThreadSummary[]>;
  /** Memory suggestions waiting for the user, for the Memory button's dot. */
  memorySuggestions: number;
  creatingProject: boolean;
  /** When the sidebar (which hosts the Workspaces/Bots switch) is hidden, the rail offers a compact mode toggle. */
  sidebarCollapsed?: boolean;
  onHome: () => void;
  onProjects?: () => void;
  onBots?: () => void;
  onProject: (id: string) => void;
  onNewProject: () => void;
  onNewThreadInProject: (project: Project) => void;
  onOpenProjectOverview: (project: Project) => void;
  onOpenProjectBoard: (project: Project) => void;
  onEditProject: (project: Project) => void;
  /** Listed in place of the projects while in Bots mode. */
  bots?: readonly RailBot[];
  onBot: (id: string) => void;
  onNewBot: () => void;
  onBotSettings: (bot: Bot) => void;
  onToggleBotMute: (bot: Bot) => void;
  onDeleteBot: (bot: Bot) => void;
  onRunBotRoutine: (bot: Bot, routine: BotRoutine) => void;
  onMemory: () => void;
  onSettings: () => void;
  onAccountSettings: () => void;
}) {
  const share = useBranding() === 'share';
  const boardOn = useFeatureFlag('board');
  // Projects reorder by dragging their icons, as they did in the sidebar; Alt+Shift+Up/Down on a focused one too.
  const sort = useProjectSort(
    projects.map(p => p.id),
    moveProject,
  );

  const byId = new Map(projects.map(p => [p.id, p]));
  const showingBots = view.kind === 'bots';
  const railBots = bots ?? [];
  const fileManager = host.platform === 'darwin' ? 'Finder' : 'file manager';

  // Remember the last active mode while visiting Memory, Settings or other pages so the rail stays stable.
  const derivedMode: RailMode | null =
    view.kind === 'bots'
      ? 'bots'
      : view.kind === 'home' || view.kind === 'project'
        ? 'projects'
        : null;

  const [lastMode, setLastMode] = useState<RailMode>(derivedMode ?? 'projects');
  if (derivedMode && derivedMode !== lastMode) setLastMode(derivedMode);
  const mode: RailMode = derivedMode ?? lastMode;

  return (
    // Transparent so the window shows through; the shorthand also clears any image layers a theme gives [data-chrome].
    <nav
      data-chrome="rail"
      aria-label={mode === 'bots' ? 'Bots' : 'Workspaces'}
      className="flex w-14 shrink-0 flex-col items-center pt-1.5 pb-3 [background:transparent]"
    >
      <span className="mb-3 flex h-9 items-center justify-center select-none">
        {share ? <ShareLogo size={18} /> : <Logo size={15} />}
      </span>
      {sidebarCollapsed && (
        <CollapsedModeSwitch
          mode={mode}
          projects={projects}
          threadsByProject={threadsByProject}
          railBots={railBots}
          onProjects={onProjects}
          onBots={onBots}
        />
      )}
      {/* Projects or bots scroll on their own when there are more than fit, so the foot stays put. */}
      {mode === 'bots' ? (
        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto pb-1 [scrollbar-width:none]">
          {railBots.map(({bot, thread}) => {
            const need = sideNeed(thread ? [thread] : []);
            const active = showingBots && view.botId === bot.id;
            const routines = bot.routines.filter(r => r.prompt.trim());
            const busyReason = routineBusyReason(bot, thread);
            const status = bot.muted
              ? need?.text
                ? `${need.text} · Muted`
                : 'Muted'
              : need?.text;

            return (
              <div key={bot.id} className="relative">
                {active && <ActiveBar />}
                <ContextMenu>
                  <ContextMenuTrigger
                    render={
                      <RailButton
                        label={bot.name}
                        status={status}
                        active={active}
                        onClick={() => onBot(bot.id)}
                        dot={need?.dot ?? null}
                        cutout
                      >
                        <BotFace
                          face={bot.face}
                          shape={bot.shape}
                          size={26}
                          mood={moodOf(thread)}
                          seed={bot.id}
                        />
                      </RailButton>
                    }
                  />
                  <ContextMenuContent className="min-w-48">
                    <ContextMenuGroup>
                      <ContextMenuLabel>{bot.name}</ContextMenuLabel>
                      {routines.length > 0 && (
                        <ContextMenuSub>
                          <ContextMenuSubTrigger>
                            <PlayIcon size={13} />
                            Run routine
                          </ContextMenuSubTrigger>
                          <ContextMenuSubContent className="min-w-52">
                            {routines.map(r => (
                              <ContextMenuItem
                                key={r.id}
                                disabled={Boolean(busyReason)}
                                title={busyReason}
                                onClick={() => {
                                  if (!busyReason) onRunBotRoutine(bot, r);
                                }}
                              >
                                <ClockIcon size={13} />
                                <span className="flex min-w-0 flex-1 flex-col">
                                  <span className="truncate">
                                    {routineLine(r)}
                                  </span>
                                  <span className="truncate text-[10.5px] text-muted-soft">
                                    {routineScheduleLabel(r)}
                                  </span>
                                </span>
                              </ContextMenuItem>
                            ))}
                          </ContextMenuSubContent>
                        </ContextMenuSub>
                      )}
                      <ContextMenuItem onClick={() => onToggleBotMute(bot)}>
                        {bot.muted ? (
                          <BellIcon size={13} />
                        ) : (
                          <BellOffIcon size={13} />
                        )}
                        {bot.muted
                          ? 'Unmute notifications'
                          : 'Mute notifications'}
                      </ContextMenuItem>
                      <ContextMenuItem onClick={() => onBotSettings(bot)}>
                        <Settings2Icon size={13} />
                        Bot settings
                      </ContextMenuItem>
                    </ContextMenuGroup>
                    <ContextMenuSeparator />
                    <ContextMenuItem
                      className={menuItemDangerClass}
                      onClick={() => onDeleteBot(bot)}
                    >
                      <TrashIcon size={13} />
                      Delete bot
                    </ContextMenuItem>
                  </ContextMenuContent>
                </ContextMenu>
              </div>
            );
          })}
          <RailButton
            label="New bot"
            active={showingBots && view.creating}
            onClick={onNewBot}
          >
            <PlusIcon size={16} />
          </RailButton>
        </div>
      ) : (
        <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-1 overflow-x-hidden overflow-y-auto pb-1 [scrollbar-width:none]">
          <div className="relative">
            {view.kind === 'home' && <ActiveBar />}
            <RailButton
              label="Recent threads"
              active={view.kind === 'home'}
              onClick={onHome}
            >
              <ClockIcon size={17} />
            </RailButton>
          </div>
          <span
            aria-hidden
            className="my-1 h-px w-6 shrink-0 bg-hairline-soft"
          />
          <div
            className={cn(
              'relative flex flex-col items-center gap-1',
              sort.dragging && '[&_*]:pointer-events-none',
            )}
          >
            {sort.order.map(id => {
              const p = byId.get(id);
              if (!p) return null;
              const threads = threadsByProject.get(id) ?? [];
              const threadIds = threads.map(t => t.id);
              const need = sideNeed(threads);
              const active = view.kind === 'project' && view.projectId === id;
              const hasLocalFolder =
                Boolean(local()) && p.sources.some(s => s.kind === 'folder');

              return (
                <div
                  key={id}
                  ref={sort.ref(id)}
                  style={sort.styleFor(id)}
                  className="relative"
                  onPointerDown={e => {
                    if (e.button === 0) sort.onPointerDown(id, e);
                  }}
                  onKeyDown={e => {
                    if (!e.altKey || !e.shiftKey) return;

                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                      e.preventDefault();
                      sort.moveBy(id, e.key === 'ArrowUp' ? -1 : 1);
                    }
                  }}
                >
                  {active && <ActiveBar />}
                  <ContextMenu>
                    <ContextMenuTrigger
                      render={
                        <RailButton
                          label={p.name}
                          status={need?.text}
                          active={active}
                          tile
                          onClick={() => onProject(id)}
                          dot={need?.dot ?? null}
                        >
                          <ProjectTile
                            icon={p.icon}
                            size={28}
                            active={active}
                          />
                        </RailButton>
                      }
                    />
                    <ContextMenuContent className="min-w-48">
                      <ContextMenuGroup>
                        <ContextMenuLabel>{p.name}</ContextMenuLabel>
                        <ContextMenuItem
                          onClick={() => onNewThreadInProject(p)}
                        >
                          <ComposeIcon size={13} />
                          New thread
                        </ContextMenuItem>
                        <ContextMenuItem
                          onClick={() => onOpenProjectOverview(p)}
                        >
                          <LayoutGridIcon size={13} />
                          Open overview
                        </ContextMenuItem>
                        {boardOn && (
                          <ContextMenuItem
                            onClick={() => onOpenProjectBoard(p)}
                          >
                            <Columns3Icon size={13} />
                            Open board
                          </ContextMenuItem>
                        )}
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuGroup>
                        {hasLocalFolder && (
                          <ContextMenuItem
                            onClick={() =>
                              void local()
                                ?.openPlace(
                                  {projectId: p.id, worktreeId: null},
                                  'reveal',
                                )
                                .catch((err: unknown) =>
                                  notify(ipcErrorMessage(err), 'error'),
                                )
                            }
                          >
                            <FolderIcon size={13} />
                            Reveal in {fileManager}
                          </ContextMenuItem>
                        )}
                        <ContextMenuItem onClick={() => onEditProject(p)}>
                          <SettingsIcon size={13} />
                          Workspace settings
                        </ContextMenuItem>
                        <ContextMenuItem
                          disabled={threadIds.length === 0}
                          onClick={() => {
                            const n = threadIds.length;
                            const what =
                              n === 1 ? 'its thread' : `all ${n} threads`;

                            if (
                              confirm(
                                `Archive ${what} in "${p.name}"? Running threads are stopped.`,
                              )
                            ) {
                              void archiveThreads(threadIds);
                            }
                          }}
                        >
                          <ArchiveIcon size={13} />
                          Archive all threads
                        </ContextMenuItem>
                      </ContextMenuGroup>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        className={menuItemDangerClass}
                        onClick={() => {
                          if (
                            confirm(
                              `Delete "${p.name}" and all of its threads? Nothing on disk is touched.`,
                            )
                          ) {
                            void host.deleteProject(p.id);
                          }
                        }}
                      >
                        <TrashIcon size={13} />
                        Delete workspace
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                </div>
              );
            })}
          </div>
          <RailButton
            label="New workspace"
            active={creatingProject}
            onClick={onNewProject}
          >
            <PlusIcon size={16} />
          </RailButton>
        </div>
      )}
      <div className="flex flex-col items-center gap-1 pt-2">
        <RailButton
          label="Memory"
          status={
            memorySuggestions
              ? `${memorySuggestions} suggestion${memorySuggestions === 1 ? '' : 's'}`
              : undefined
          }
          active={view.kind === 'memory'}
          onPointerEnter={MemoryPage.preload}
          onFocus={MemoryPage.preload}
          onClick={onMemory}
          dot={memorySuggestions ? NEED_DOT.waiting : null}
        >
          <BrainIcon size={17} />
        </RailButton>
        <RailButton
          label="Settings"
          shortcut={SETTINGS_KEY}
          active={view.kind === 'settings'}
          onPointerEnter={SettingsPage.preload}
          onFocus={SettingsPage.preload}
          onClick={onSettings}
        >
          <SettingsIcon size={17} />
        </RailButton>
        <RailAccountButton onOpenAccountSettings={onAccountSettings} />
      </div>
    </nav>
  );
}

/** Compact mode toggle shown on the rail only when the sidebar (which hosts the full switch) is collapsed. */
function CollapsedModeSwitch({
  mode,
  projects,
  threadsByProject,
  railBots,
  onProjects,
  onBots,
}: {
  mode: RailMode;
  projects: readonly Project[];
  threadsByProject: ReadonlyMap<string, ThreadSummary[]>;
  railBots: readonly RailBot[];
  onProjects?: () => void;
  onBots?: () => void;
}) {
  const onSwitch = mode === 'bots' ? onProjects : onBots;
  if (!onSwitch) return null;

  const need =
    mode === 'bots'
      ? sideNeed(projects.flatMap(p => threadsByProject.get(p.id) ?? []))
      : sideNeed(railBots.flatMap(b => (b.thread ? [b.thread] : [])));

  return (
    <div className="mb-2 flex flex-col items-center">
      <RailButton
        label={mode === 'bots' ? 'Switch to Workspaces' : 'Switch to Bots'}
        status={need?.text}
        active={false}
        dot={need?.dot ?? null}
        onClick={onSwitch}
      >
        {mode === 'bots' ? <OrbitIcon size={17} /> : <BotIcon size={17} />}
      </RailButton>
      <span aria-hidden className="mt-2 h-px w-6 bg-hairline-soft" />
    </div>
  );
}

/** The open project or bot gets a short bar at the rail's edge, so it reads as the column's subject. */
function ActiveBar() {
  return (
    <span
      aria-hidden
      className="absolute top-2 bottom-2 -left-2.5 w-[3px] rounded-r-[3px] bg-ink/70"
    />
  );
}

/**
 * A rail item: its icon on a tile that lifts off the floor when it's the current one, its name in a tooltip to the
 * right, and an optional dot in its corner for what needs you there.
 */
function RailButton({
  active,
  tile = false,
  label,
  status,
  shortcut,
  dot,
  cutout = false,
  children,
  className,
  ...props
}: Omit<ComponentProps<'button'>, 'children'> & {
  active: boolean;
  /** The child already draws its own elevated tile and active highlight, so skip the button's outer halo. */
  tile?: boolean;
  label: string;
  /** Optional secondary status line shown under the label in the tooltip. */
  status?: string;
  shortcut?: string;
  /** One of NEED_DOT's classes, drawn in the top right corner. */
  dot?: string | null;
  /** Rings the dot in the floor's colour, a gap that sets it apart from an icon that reaches the corner, like a bot's face. */
  cutout?: boolean;
  children: ReactNode;
}) {
  const ariaLabel = status ? `${label} · ${status}` : label;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={ariaLabel}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-[9px] text-muted-ink outline-none transition-[background-color,color,box-shadow,transform] duration-(--duration-fast) ease-(--ease-out) focus-visible:outline-3 focus-visible:outline-focus-ring focus-visible:outline-solid',
              tile
                ? 'hover:scale-[1.04]'
                : cn(
                    'hover:bg-[color-mix(in_oklab,var(--color-floor-hover),var(--color-ink)_7%)] hover:text-ink',
                    active &&
                      'bg-[color-mix(in_oklab,var(--color-surface),var(--color-ink)_9%)] text-ink shadow-(--shadow-card-edge) hover:bg-[color-mix(in_oklab,var(--color-surface),var(--color-ink)_13%)]',
                  ),
              className,
            )}
            {...props}
          />
        }
      >
        {children}
        {dot && (
          <span
            aria-hidden
            className={cn(
              'absolute flex',
              tile ? 'top-0.5 right-0.5' : 'top-1.5 right-1.5',
            )}
          >
            <span
              className={cn(dot, (tile || cutout) && 'ring-2 ring-floor')}
            />
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent
        side="right"
        sideOffset={8}
        className="flex-col items-start gap-0.5 text-left"
      >
        <div className="flex items-center gap-2">
          <span>{label}</span>
          {shortcut && (
            <kbd className="rounded-[3px] border border-hairline-soft bg-surface-card px-1 py-px font-mono text-[10px] leading-3.5 font-normal text-muted-soft">
              {shortcut}
            </kbd>
          )}
        </div>
        {status && (
          <div className="flex items-center gap-1.5 text-[11px] leading-3.5 font-normal text-muted-soft">
            {dot && <span aria-hidden className={cn('shrink-0', dot)} />}
            <span>{status}</span>
          </div>
        )}
      </TooltipContent>
    </Tooltip>
  );
}
