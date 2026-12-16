import type {
  Bot,
  BotFace as BotFaceId,
  BotInput,
  BotRoutine,
  BotShape,
} from '@n8n-loop/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-loop/protocol/host-api/types';
import {
  ArrowUpToLineIcon,
  BellIcon,
  ChevronRightIcon,
  FolderInputIcon,
  BellOffIcon,
  ClockIcon,
  PlayIcon,
  Settings2Icon,
} from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  useMemo,
  useRef,
  useState,
} from 'react';

import {MoreIcon, PlusIcon, TrashIcon} from '@/components/icons';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {menuItemDangerClass} from '@/components/ui/menu-styles';
import {BotFace, moodOf} from '@/features/bots';
import {useBotFolds} from '@/features/bots/bot-folds';
import {
  type BotDropTarget,
  type BotWaitingSummary,
  buildBotTree,
  flattenBotTree,
  siblingCountOf,
  validMoveTargets,
  waitingLabel,
} from '@/features/bots/bot-tree';
import {
  routineBusyReason,
  routineLine,
  routineScheduleLabel,
} from '@/features/bots/run-routine';
import {useBotTreeDnd} from '@/features/bots/use-bot-tree-dnd';
import {host} from '@/lib/host';
import {cn} from '@/lib/utils';

import {
  SidebarAction,
  SidebarFold,
  SidebarFoldRow,
  SidebarLabel,
  SidebarRow,
  SidebarRowActions,
  SidebarRowMain,
} from './sidebar-parts';
import {NEED_DOT, sideNeed} from './thread-needs';
import {ThreadStatusMark} from './thread-row';

const BOTS_OPEN_KEY = 'rokura.sidebar.botsOpen';
const BOTS_HEIGHT_KEY = 'rokura.sidebar.botsHeight';
const INDENT = 16;
const DEFAULT_HEIGHT = 218;
const MIN_HEIGHT = 96;
const MAX_HEIGHT = 440;

function dropProps(target: BotDropTarget | null, dragging: boolean) {
  return {
    'data-drop-kind': target?.kind,
    'data-drop-valid': target?.valid,
    className: cn(
      'shrink-0',
      dragging && 'opacity-45',
      target && !target.valid && 'ring-2 ring-danger ring-inset',
      target?.valid &&
        target.kind === 'into' &&
        'bg-selected/70 ring-2 ring-primary ring-inset',
    ),
  };
}

function DropLine({target}: {target: BotDropTarget | null}) {
  if (!target || (target.kind !== 'before' && target.kind !== 'after'))
    return null;

  return (
    <span
      aria-hidden
      style={{left: target.depth * INDENT + 4}}
      className={cn(
        'absolute right-1 z-10 h-0.5 rounded-full',
        target.kind === 'before' ? 'top-0' : 'bottom-0',
        target.valid ? 'bg-primary' : 'bg-danger',
      )}
    />
  );
}

function clampHeight(px: number): number {
  return Math.max(MIN_HEIGHT, Math.min(MAX_HEIGHT, Math.round(px)));
}

function loadBotsOpen(): boolean {
  try {
    return localStorage.getItem(BOTS_OPEN_KEY) !== '0';
  } catch {
    return true;
  }
}

function saveBotsOpen(open: boolean): void {
  try {
    localStorage.setItem(BOTS_OPEN_KEY, open ? '1' : '0');
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function loadBotsHeight(): number {
  try {
    const raw = localStorage.getItem(BOTS_HEIGHT_KEY);
    if (!raw) return DEFAULT_HEIGHT;
    const parsed = Number(raw);

    return Number.isFinite(parsed) ? clampHeight(parsed) : DEFAULT_HEIGHT;
  } catch {
    return DEFAULT_HEIGHT;
  }
}

function saveBotsHeight(px: number): void {
  try {
    localStorage.setItem(BOTS_HEIGHT_KEY, String(clampHeight(px)));
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

const HERO_FACES: readonly {
  id: string;
  face: BotFaceId;
  shape: BotShape;
}[] = [
  {id: 'starter-1', face: 'iris', shape: 'orb'},
  {id: 'starter-2', face: 'lagoon', shape: 'cushion'},
  {id: 'starter-3', face: 'citrus', shape: 'puff'},
  {id: 'starter-4', face: 'dusk', shape: 'kitty'},
];

const STARTERS: readonly {
  label: string;
  tag: string;
  draft: BotInput;
}[] = [
  {
    label: 'Commit Reviewer',
    tag: 'on commit',
    draft: {
      name: 'Commit Reviewer',
      job: 'You review new commits for bugs, edge cases, regressions, and missing tests. Summarize what matters first, keep feedback concise, and flag only real issues.',
      face: 'lagoon',
      shape: 'cushion',
      mcpServers: [],
      policy: 'ask',
      routines: [],
      triggers: [
        {
          when: {source: 'loop', event: 'git.committed'},
          prompt:
            'Review the commit diff for bugs, edge cases, or missing tests, and summarize anything that needs fixing in a few lines.',
          enabled: true,
        },
      ],
    },
  },
  {
    label: 'Orchestrator',
    tag: 'on demand',
    draft: {
      name: 'Orchestrator',
      job: 'You coordinate work across my workspaces and bots. Break larger requests into focused coding threads, hand specialized tasks to the right bot, track progress, and report back concise outcomes with links.',
      face: 'citrus',
      shape: 'puff',
      mcpServers: [],
      policy: 'ask',
      routines: [],
      triggers: [],
      canCreateBots: true,
    },
  },
  {
    label: 'Standup Digest',
    tag: '9:00 AM',
    draft: {
      name: 'Standup Digest',
      job: "You put together a brief weekday morning update from recent threads and connected apps covering yesterday's progress, today's priorities, and anything blocked.",
      face: 'iris',
      shape: 'orb',
      mcpServers: [],
      policy: 'ask',
      routines: [
        {
          prompt:
            'Check my recent threads and connected apps, then summarize what moved forward since yesterday, what needs attention today, and anything blocked.',
          schedule: {kind: 'weekdays', time: '09:00'},
          enabled: true,
        },
      ],
    },
  },
];

/**
 * The collapsible, resizable Bots section pinned to the bottom of the unified sidebar.
 * Remembers its collapsed state and resized height across launches.
 */
export function BotsSection({
  bots,
  threads,
  activeBotId,
  maxDepth,
  waitingMap,
  onSelectBot,
  onNewBot,
  onBotSettings,
  onToggleBotMute,
  onDeleteBot,
  onRunBotRoutine,
}: {
  bots: readonly Bot[];
  threads: readonly ThreadSummary[];
  activeBotId: string | null;
  maxDepth?: number;
  waitingMap: ReadonlyMap<string, BotWaitingSummary>;
  onSelectBot: (bot: Bot) => void;
  onNewBot: (draft?: BotInput) => void;
  onBotSettings: (bot: Bot) => void;
  onToggleBotMute: (bot: Bot) => void;
  onDeleteBot: (bot: Bot) => void;
  onRunBotRoutine: (bot: Bot, routine: BotRoutine) => void;
}) {
  const [open, setOpen] = useState(loadBotsOpen);
  const [height, setHeight] = useState(loadBotsHeight);
  const [resizing, setResizing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    startY: number;
    startH: number;
    lastH: number;
  } | null>(null);

  const toggleOpen = () => {
    setOpen(prev => {
      const next = !prev;
      saveBotsOpen(next);

      return next;
    });
  };

  const onResizeStart = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const measured = listRef.current?.getBoundingClientRect().height ?? height;
    const startH = clampHeight(measured);
    dragRef.current = {startY: e.clientY, startH, lastH: startH};
    setResizing(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onResizeMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const next = clampHeight(drag.startH + (drag.startY - e.clientY));
    drag.lastH = next;
    setHeight(next);
  };

  const onResizeEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    setResizing(false);
    saveBotsHeight(drag.lastH);

    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const [folds, toggleFold, setFolded] = useBotFolds();
  const rows = useMemo(
    () => flattenBotTree(buildBotTree(bots), folds),
    [bots, folds],
  );

  const destinations = useMemo(
    () =>
      new Map(
        bots.map(bot => [bot.id, validMoveTargets(bots, bot.id, maxDepth)]),
      ),
    [bots, maxDepth],
  );

  function move(id: string, index: number, parentId: string | null) {
    // A menu destination can be inside another collapsed branch.
    const seen = new Set<string>();
    let current = parentId;

    while (current && !seen.has(current)) {
      seen.add(current);
      setFolded(current, false);
      current = bots.find(bot => bot.id === current)?.parentId ?? null;
    }

    void host
      .moveBot(id, index, parentId)
      .catch((error: unknown) => console.error(error));
  }

  const dnd = useBotTreeDnd(bots, rows, move, maxDepth);
  const drop = dnd.drag?.drop;
  let collapsedNeed: {dot: string; text: string} | null = null;

  if (!open && bots.length > 0) {
    collapsedNeed = bots.some(bot => waitingMap.get(bot.id)?.waiting)
      ? {dot: NEED_DOT.waiting, text: 'A bot needs your input'}
      : sideNeed([...threads]);
  }

  const threadById = new Map(threads.map(t => [t.id, t]));

  return (
    <div className="relative shrink-0 border-t border-hairline-soft px-2 pt-1">
      {open && bots.length > 0 && (
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize Bots section"
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
          className={cn(
            'group absolute inset-x-0 -top-1 z-10 flex h-2 cursor-row-resize items-center justify-center',
            resizing && 'select-none',
          )}
        >
          <span
            aria-hidden
            className={cn(
              'h-px w-full transition-colors',
              resizing ? 'bg-ink/35' : 'bg-transparent group-hover:bg-ink/25',
            )}
          />
        </div>
      )}

      <SidebarFoldRow>
        <span className="flex items-center gap-1.5">
          <SidebarFold
            open={open}
            count={bots.length > 0 ? bots.length : undefined}
            onClick={toggleOpen}
          >
            Bots
          </SidebarFold>
          {collapsedNeed && (
            <span
              aria-label={collapsedNeed.text}
              title={collapsedNeed.text}
              className={collapsedNeed.dot}
            />
          )}
        </span>
        <SidebarAction
          title="New bot"
          aria-label="New bot"
          onClick={() => onNewBot()}
        >
          <PlusIcon size={13} />
        </SidebarAction>
      </SidebarFoldRow>

      {open && bots.length > 0 && (
        <div
          ref={listRef}
          style={{maxHeight: height}}
          className={cn(
            'flex flex-col gap-px overflow-y-auto pb-2 [scrollbar-width:thin]',
            dnd.drag && 'select-none [&_*]:pointer-events-none',
          )}
        >
          {rows.map(row => {
            const {bot, depth, hasChildren, collapsed} = row;
            const target = drop?.targetId === bot.id ? drop : null;
            const summary = waitingMap.get(bot.id);
            const waitText = summary && waitingLabel(summary, collapsed);
            const targets = destinations.get(bot.id);
            const moveTo = (parentId: string | null) =>
              move(bot.id, siblingCountOf(bots, parentId, bot.id), parentId);

            const thread = threadById.get(bot.threadId);
            const active = activeBotId === bot.id;
            const routines = bot.routines.filter(r => r.prompt.trim());
            const busyReason = routineBusyReason(bot, thread);

            return (
              <ContextMenu key={bot.id}>
                <ContextMenuTrigger
                  render={
                    <SidebarRow
                      active={active}
                      ref={dnd.ref(bot.id)}
                      data-bot-id={bot.id}
                      data-bot-depth={depth}
                      data-bot-parent-id={row.parentId ?? ''}
                      data-bot-waiting={waitText ? 'true' : undefined}
                      style={{paddingLeft: depth * INDENT}}
                      {...dropProps(target, dnd.drag?.id === bot.id)}
                    >
                      <DropLine target={target} />
                      {hasChildren && (
                        <button
                          type="button"
                          aria-label={`${collapsed ? 'Expand' : 'Collapse'} ${bot.name} reports`}
                          aria-expanded={!collapsed}
                          onClick={() => toggleFold(bot.id)}
                          className="flex h-full w-5 shrink-0 cursor-pointer items-center justify-center text-muted-ink hover:text-ink"
                        >
                          <ChevronRightIcon
                            size={12}
                            className={!collapsed ? 'rotate-90' : undefined}
                          />
                        </button>
                      )}
                      <SidebarRowMain
                        className={hasChildren ? 'pl-0.5' : undefined}
                        onClick={() => onSelectBot(bot)}
                        title={
                          waitText ? `${bot.name} · ${waitText}` : bot.name
                        }
                        onPointerDown={e => dnd.onPointerDown(bot.id, e)}
                        onKeyDown={e => {
                          if (
                            e.altKey &&
                            e.shiftKey &&
                            (e.key === 'ArrowUp' || e.key === 'ArrowDown')
                          ) {
                            e.preventDefault();
                            dnd.moveBy(row, e.key === 'ArrowUp' ? -1 : 1);
                          }
                        }}
                      >
                        <BotFace
                          face={bot.face}
                          shape={bot.shape}
                          size={16}
                          mood={waitText ? 'waiting' : moodOf(thread)}
                          seed={bot.id}
                        />
                        <SidebarLabel>{bot.name}</SidebarLabel>
                        {bot.muted && (
                          <BellOffIcon
                            size={11}
                            aria-label="Notifications muted"
                            className="shrink-0 text-muted-soft"
                          />
                        )}
                        {waitText ? (
                          <span
                            aria-label={waitText}
                            title={waitText}
                            className={cn('shrink-0', NEED_DOT.waiting)}
                          />
                        ) : (
                          thread && <ThreadStatusMark thread={thread} />
                        )}
                      </SidebarRowMain>
                      <SidebarRowActions>
                        <SidebarAction
                          title="Bot settings"
                          aria-label={`Settings for ${bot.name}`}
                          onClick={() => onBotSettings(bot)}
                        >
                          <Settings2Icon size={12} />
                        </SidebarAction>
                        <DropdownMenu>
                          <DropdownMenuTrigger
                            render={
                              <SidebarAction
                                title={`${bot.name} actions`}
                                aria-label={`Actions for ${bot.name}`}
                              />
                            }
                          >
                            <MoreIcon size={14} />
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            sideOffset={6}
                            className="min-w-48"
                          >
                            <BotMenuItems
                              kind="dropdown"
                              bot={bot}
                              routines={routines}
                              busyReason={busyReason}
                              targets={targets}
                              onMoveTo={moveTo}
                              onRunBotRoutine={onRunBotRoutine}
                              onToggleBotMute={onToggleBotMute}
                              onBotSettings={onBotSettings}
                              onDeleteBot={onDeleteBot}
                            />
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </SidebarRowActions>
                    </SidebarRow>
                  }
                />
                <ContextMenuContent className="min-w-48">
                  <BotMenuItems
                    kind="context"
                    bot={bot}
                    routines={routines}
                    busyReason={busyReason}
                    targets={targets}
                    onMoveTo={moveTo}
                    onRunBotRoutine={onRunBotRoutine}
                    onToggleBotMute={onToggleBotMute}
                    onBotSettings={onBotSettings}
                    onDeleteBot={onDeleteBot}
                  />
                </ContextMenuContent>
              </ContextMenu>
            );
          })}
          {drop?.kind === 'top-level-end' && (
            <span
              aria-hidden
              data-drop-kind={drop.kind}
              className="mx-1 h-0.5 shrink-0 rounded-full bg-primary"
            />
          )}
        </div>
      )}

      {open && bots.length === 0 && (
        <div className="pt-1 pb-2">
          <div className="rounded-[10px] border border-hairline-soft bg-gradient-to-b from-floor-hover/60 to-floor-hover/20 p-3">
            <div className="flex items-center gap-1.5">
              {HERO_FACES.map(b => (
                <BotFace
                  key={b.id}
                  face={b.face}
                  shape={b.shape}
                  size={20}
                  mood="idle"
                  seed={b.id}
                />
              ))}
            </div>
            <div className="mt-2.5 text-[13px] font-medium text-ink">
              Automate recurring work
            </div>
            <p className="mt-1 type-caption leading-relaxed text-muted-soft">
              Set a schedule or trigger and let a bot handle reviews, triage,
              and digests in the background.
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1">
              {STARTERS.map(s => (
                <button
                  key={s.label}
                  type="button"
                  onClick={() => onNewBot(s.draft)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-hairline-soft bg-bg-main/45 px-2 py-0.5 text-[11px] text-muted-soft transition-colors hover:border-hairline hover:bg-selected hover:text-ink"
                >
                  <span>{s.label}</span>
                  <span className="text-[10px] opacity-60">{s.tag}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => onNewBot()}
              className="mt-3 flex h-7 w-full cursor-pointer items-center justify-center gap-1.5 rounded-[7px] border border-hairline bg-selected/85 text-[12px] font-medium text-ink transition-colors hover:bg-selected"
            >
              <PlusIcon size={12} />
              <span>New bot</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function BotMenuItems({
  kind,
  bot,
  routines,
  busyReason,
  targets,
  onMoveTo,
  onRunBotRoutine,
  onToggleBotMute,
  onBotSettings,
  onDeleteBot,
}: {
  kind: 'context' | 'dropdown';
  bot: Bot;
  routines: BotRoutine[];
  busyReason: string | undefined;
  targets: {canMoveToTopLevel: boolean; parents: {bot: Bot; depth: number}[]} | undefined;
  onMoveTo: (parentId: string | null) => void;
  onRunBotRoutine: (bot: Bot, routine: BotRoutine) => void;
  onToggleBotMute: (bot: Bot) => void;
  onBotSettings: (bot: Bot) => void;
  onDeleteBot: (bot: Bot) => void;
}) {
  const Group = kind === 'context' ? ContextMenuGroup : DropdownMenuGroup;
  const Label = kind === 'context' ? ContextMenuLabel : DropdownMenuLabel;
  const Item = kind === 'context' ? ContextMenuItem : DropdownMenuItem;
  const Separator =
    kind === 'context' ? ContextMenuSeparator : DropdownMenuSeparator;

  const Sub = kind === 'context' ? ContextMenuSub : DropdownMenuSub;

  const SubTrigger =
    kind === 'context' ? ContextMenuSubTrigger : DropdownMenuSubTrigger;

  const routineItems = routines.map(r => (
    <Item
      key={r.id}
      disabled={Boolean(busyReason)}
      title={busyReason}
      className="h-auto items-start py-1.5"
      onClick={() => {
        if (!busyReason) onRunBotRoutine(bot, r);
      }}
    >
      <ClockIcon className="mt-0.5 size-3" />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[12px] leading-[16px]">
          {routineLine(r)}
        </span>
        <span className="truncate text-[11px] leading-[15px] text-muted-soft/70">
          {routineScheduleLabel(r)}
        </span>
      </span>
    </Item>
  ));

  return (
    <>
      <Group>
        <Label>{bot.name}</Label>
        {routines.length > 0 && (
          <Sub>
            <SubTrigger>
              <PlayIcon size={13} />
              Run routine
            </SubTrigger>
            {kind === 'context' ? (
              <ContextMenuSubContent className="min-w-56 max-w-72">
                {routineItems}
              </ContextMenuSubContent>
            ) : (
              <DropdownMenuSubContent
                alignOffset={-5}
                sideOffset={2}
                className="min-w-56 max-w-72"
              >
                {routineItems}
              </DropdownMenuSubContent>
            )}
          </Sub>
        )}
        {targets &&
          (targets.canMoveToTopLevel || targets.parents.length > 0) && (
            <Sub>
              <SubTrigger>
                <FolderInputIcon size={13} />
                Move to
              </SubTrigger>
              {kind === 'context' ? (
                <ContextMenuSubContent className="min-w-48">
                  {targets.canMoveToTopLevel && (
                    <ContextMenuItem onClick={() => onMoveTo(null)}>
                      <ArrowUpToLineIcon size={13} />
                      Top level
                    </ContextMenuItem>
                  )}
                  {targets.parents.map(({bot: parent, depth: level}) => (
                    <ContextMenuItem
                      key={parent.id}
                      onClick={() => onMoveTo(parent.id)}
                    >
                      <span style={{marginLeft: level * 12}}>
                        <BotFace
                          face={parent.face}
                          shape={parent.shape}
                          size={14}
                          seed={parent.id}
                          mood="idle"
                        />
                      </span>
                      <span className="truncate">{parent.name}</span>
                    </ContextMenuItem>
                  ))}
                </ContextMenuSubContent>
              ) : (
                <DropdownMenuSubContent
                  alignOffset={-5}
                  sideOffset={2}
                  className="min-w-48"
                >
                  {targets.canMoveToTopLevel && (
                    <DropdownMenuItem onClick={() => onMoveTo(null)}>
                      <ArrowUpToLineIcon size={13} />
                      Top level
                    </DropdownMenuItem>
                  )}
                  {targets.parents.map(({bot: parent, depth: level}) => (
                    <DropdownMenuItem
                      key={parent.id}
                      onClick={() => onMoveTo(parent.id)}
                    >
                      <span style={{marginLeft: level * 12}}>
                        <BotFace
                          face={parent.face}
                          shape={parent.shape}
                          size={14}
                          seed={parent.id}
                          mood="idle"
                        />
                      </span>
                      <span className="truncate">{parent.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              )}
            </Sub>
          )}
        <Item onClick={() => onToggleBotMute(bot)}>
          {bot.muted ? <BellIcon size={13} /> : <BellOffIcon size={13} />}
          {bot.muted ? 'Unmute notifications' : 'Mute notifications'}
        </Item>
        <Item onClick={() => onBotSettings(bot)}>
          <Settings2Icon size={13} />
          Bot settings
        </Item>
      </Group>
      <Separator />
      <Item className={menuItemDangerClass} onClick={() => onDeleteBot(bot)}>
        <TrashIcon size={13} />
        Delete bot
      </Item>
    </>
  );
}
