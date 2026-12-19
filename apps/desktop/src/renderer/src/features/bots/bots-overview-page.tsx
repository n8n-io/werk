import type {Bot, BotsView} from '@n8n-loop/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-loop/protocol/host-api/types';
import {
  BotIcon,
  ClockIcon,
  LayoutGridIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
  VolumeXIcon,
} from 'lucide-react';
import {useMemo, useState} from 'react';

import {SpinnerIcon} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {NEED_DOT} from '@/features/sidebar/thread-needs';
import {relativeTime} from '@/lib/relative-time';
import {cn} from '@/lib/utils';

import {BotFace} from './bot-face';
import {moodOf} from './bot-palette';
import {
  type BotWaitingSummary,
  buildBotTree,
  flattenBotTree,
  waitingLabel,
} from './bot-tree';
import {
  routineBusyReason,
  routineLine,
  routineScheduleLabel,
  runRoutineNow,
} from './run-routine';

export type BotsOverviewTab = 'all' | 'waiting' | 'routines';

type BotState = 'waiting' | 'working' | 'unread' | 'idle';

const EMPTY_BOTS: Bot[] = [];

function formatNextRun(ts?: number | null): string | null {
  if (!ts) return null;
  const diffMs = ts - Date.now();
  if (diffMs <= 0) return 'Due now';
  const mins = Math.round(diffMs / 60_000);
  if (mins < 60) return `in ${mins}m`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `in ${hours}h`;
  const days = Math.round(hours / 24);

  return `in ${days}d`;
}

function botState(
  bot: Bot,
  thread: ThreadSummary | undefined,
  waitingMap: ReadonlyMap<string, BotWaitingSummary>,
): BotState {
  if (waitingMap.get(bot.id)?.waiting || thread?.status === 'waiting')
    return 'waiting';
  if (thread?.status === 'running') return 'working';
  if (thread?.unread) return 'unread';

  return 'idle';
}

function StatusDot({
  state,
  waitingTooltip,
}: {
  state: BotState;
  waitingTooltip?: string;
}) {
  if (state === 'idle') return null;

  const label =
    state === 'waiting'
      ? (waitingTooltip ?? 'Needs input')
      : state === 'working'
        ? 'Working'
        : 'New reply';

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={label}
            className="inline-flex size-4 shrink-0 items-center justify-center"
          />
        }
      >
        {state === 'waiting' ? (
          <span className={NEED_DOT.waiting} />
        ) : state === 'working' ? (
          <SpinnerIcon size={12} className="shrink-0 text-muted-ink" />
        ) : (
          <span className={NEED_DOT.unread} />
        )}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

/** Sidebar navigation shown while the Bots rail section is active. */
export function BotsOverviewNav({
  botsView,
  threads,
  waitingMap,
  selectedBotId,
  onSelectOverview,
  onSelectBot,
  onNewBot,
}: {
  botsView: BotsView | null;
  threads: ThreadSummary[];
  waitingMap: ReadonlyMap<string, BotWaitingSummary>;
  selectedBotId: string | null;
  onSelectOverview: () => void;
  onSelectBot: (bot: Bot) => void;
  onNewBot: () => void;
}) {
  const bots = botsView?.bots ?? EMPTY_BOTS;
  const threadById = useMemo(
    () => new Map(threads.map(t => [t.id, t])),
    [threads],
  );

  const tree = useMemo(
    () => flattenBotTree(buildBotTree(bots), new Set()),
    [bots],
  );

  return (
    <div className="flex flex-col gap-5 pr-2 pb-4">
      <div className="flex flex-col gap-0.5">
        <button
          type="button"
          onClick={onSelectOverview}
          aria-current={selectedBotId === null ? 'page' : undefined}
          className={cn(
            'flex h-8 w-full cursor-pointer items-center justify-between rounded-(--radius-sm) px-2 text-left type-small transition-colors',
            selectedBotId === null
              ? 'bg-selected font-medium text-ink'
              : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
          )}
        >
          <span className="flex items-center gap-2">
            <LayoutGridIcon className="size-3.5 shrink-0 opacity-75" />
            <span>Overview</span>
          </span>
          <span className="type-caption text-muted-soft tabular-nums">
            {bots.length}
          </span>
        </button>
      </div>

      <div className="flex flex-col gap-1">
        <div className="flex items-center justify-between px-2">
          <span className="type-caption font-medium uppercase tracking-wide text-muted-soft">
            Bots
          </span>
          <button
            type="button"
            onClick={onNewBot}
            aria-label="New bot"
            className="flex size-5 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft transition-colors hover:bg-hairline-soft hover:text-ink"
          >
            <PlusIcon className="size-3.5" />
          </button>
        </div>

        <div className="flex flex-col gap-0.5">
          {tree.map(({bot, depth}) => {
            const thread = threadById.get(bot.threadId);
            const state = botState(bot, thread, waitingMap);
            const active = selectedBotId === bot.id;

            return (
              <button
                key={bot.id}
                type="button"
                onClick={() => onSelectBot(bot)}
                aria-current={active ? 'page' : undefined}
                style={depth > 0 ? {paddingLeft: 8 + depth * 14} : undefined}
                className={cn(
                  'flex h-8 w-full cursor-pointer items-center gap-2 rounded-(--radius-sm) px-2 text-left type-small transition-colors',
                  active
                    ? 'bg-selected font-medium text-ink'
                    : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                )}
              >
                <BotFace
                  face={bot.face}
                  shape={bot.shape}
                  mood={state === 'waiting' ? 'waiting' : moodOf(thread)}
                  size={17}
                />
                <span
                  className={cn(
                    'min-w-0 flex-1 truncate',
                    bot.muted && 'text-muted-soft',
                  )}
                >
                  {bot.name}
                </span>
                <span className="flex size-4 shrink-0 items-center justify-center">
                  {state === 'waiting' ? (
                    <span className={NEED_DOT.waiting} />
                  ) : state === 'working' ? (
                    <SpinnerIcon
                      size={12}
                      className="shrink-0 text-muted-ink"
                    />
                  ) : state === 'unread' ? (
                    <span className={NEED_DOT.unread} />
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/** Full overview of all bots, their hierarchy, status, and scheduled routines. */
export function BotsOverviewPage({
  botsView,
  threads,
  waitingMap,
  onSelectBot,
  onNewBot,
  onEditBot,
}: {
  botsView: BotsView | null;
  threads: ThreadSummary[];
  waitingMap: ReadonlyMap<string, BotWaitingSummary>;
  onSelectBot: (bot: Bot) => void;
  onNewBot: () => void;
  onEditBot: (bot: Bot) => void;
}) {
  const [tab, setTab] = useState<BotsOverviewTab>('all');
  const [query, setQuery] = useState('');

  const bots = botsView?.bots ?? EMPTY_BOTS;
  const threadById = useMemo(
    () => new Map(threads.map(t => [t.id, t])),
    [threads],
  );

  const tree = useMemo(
    () => flattenBotTree(buildBotTree(bots), new Set()),
    [bots],
  );

  const needle = query.trim().toLowerCase();

  const waitingCount = useMemo(
    () =>
      bots.filter(
        b => botState(b, threadById.get(b.threadId), waitingMap) === 'waiting',
      ).length,
    [bots, threadById, waitingMap],
  );

  const activeTab: BotsOverviewTab =
    tab === 'waiting' && waitingCount === 0 ? 'all' : tab;

  const allRoutines = useMemo(
    () =>
      bots
        .flatMap(bot =>
          bot.routines.map(routine => ({
            bot,
            routine,
          })),
        )
        .sort(
          (a, b) =>
            (a.routine.nextRunAt ?? Number.MAX_SAFE_INTEGER) -
            (b.routine.nextRunAt ?? Number.MAX_SAFE_INTEGER),
        ),
    [bots],
  );

  const filteredRoutines = useMemo(() => {
    if (!needle) return allRoutines;

    return allRoutines.filter(
      ({bot, routine}) =>
        bot.name.toLowerCase().includes(needle) ||
        routine.prompt.toLowerCase().includes(needle),
    );
  }, [allRoutines, needle]);

  const filteredTree = useMemo(
    () =>
      tree.filter(({bot}) => {
        const thread = threadById.get(bot.threadId);
        const state = botState(bot, thread, waitingMap);
        if (activeTab === 'waiting' && state !== 'waiting') return false;
        if (!needle) return true;

        return (
          bot.name.toLowerCase().includes(needle) ||
          bot.job.toLowerCase().includes(needle) ||
          (botsView?.last?.[bot.id] ?? '').toLowerCase().includes(needle)
        );
      }),
    [tree, threadById, waitingMap, activeTab, needle, botsView?.last],
  );

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[820px] flex-col px-8 pt-8 pb-16">
        <div className="flex items-center justify-between gap-4">
          <h1 className="type-title font-medium tracking-tight text-ink">
            Bots
          </h1>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7.5 gap-1.5 px-2.5 type-small text-ink"
            onClick={onNewBot}
          >
            <PlusIcon className="size-3.5" />
            New bot
          </Button>
        </div>

        <div className="mt-5 flex items-center justify-between gap-4 border-b border-line-subtle pb-2.5">
          <div className="flex items-center gap-5">
            {(
              [
                {id: 'all', label: 'All', count: bots.length},
                ...(waitingCount > 0
                  ? [
                      {
                        id: 'waiting' as const,
                        label: 'Needs input',
                        count: waitingCount,
                      },
                    ]
                  : []),
                {
                  id: 'routines',
                  label: 'Routines',
                  count: allRoutines.length,
                },
              ] as const
            ).map(item => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={cn(
                  'relative -mb-[11px] flex cursor-pointer items-center gap-1.5 pb-2.5 type-small transition-colors',
                  activeTab === item.id
                    ? 'font-medium text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[1.5px] after:bg-ink'
                    : 'text-muted-ink hover:text-ink',
                )}
              >
                <span>{item.label}</span>
                <span className="type-caption text-muted-soft tabular-nums">
                  {item.count}
                </span>
              </button>
            ))}
          </div>

          <div className="relative w-[200px]">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-soft" />
            <Input
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="Filter..."
              aria-label="Filter bots"
              className="h-7 border-transparent bg-transparent pl-7.5 type-small shadow-none hover:bg-floor-hover focus-visible:border-line focus-visible:bg-floor-hover"
            />
          </div>
        </div>

        {activeTab === 'routines' ? (
          filteredRoutines.length === 0 ? (
            <div className="mt-12 flex flex-col items-center gap-2 text-center">
              <ClockIcon className="size-5 text-muted-soft" />
              <p className="type-small text-muted-ink">
                {needle
                  ? `No routines match "${query.trim()}".`
                  : 'No scheduled routines yet.'}
              </p>
            </div>
          ) : (
            <ul className="mt-3 flex flex-col">
              {filteredRoutines.map(({bot, routine}) => {
                const thread = threadById.get(bot.threadId);
                const busy = routineBusyReason(bot, thread);

                return (
                  <li
                    key={`${bot.id}-${routine.id}`}
                    className="group/row flex items-center gap-3.5 rounded-(--radius-md) px-2.5 py-2.5 transition-colors hover:bg-floor-hover/60"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectBot(bot)}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
                    >
                      <BotFace face={bot.face} shape={bot.shape} size={22} />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="type-small font-medium text-ink">
                            {bot.name}
                          </span>
                          <span className="inline-flex items-center gap-1 type-caption text-muted-soft">
                            <ClockIcon className="size-3" />
                            {routineScheduleLabel(routine)}
                          </span>
                        </div>
                        <p className="mt-0.5 truncate type-small text-muted-ink">
                          {routineLine(routine)}
                        </p>
                      </div>
                    </button>

                    <span className="shrink-0 type-caption text-muted-soft tabular-nums">
                      {formatNextRun(routine.nextRunAt) ?? ''}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      title={busy}
                      className="h-7 shrink-0 gap-1 px-2 type-caption text-muted-ink opacity-0 transition-opacity hover:text-ink group-hover/row:opacity-100 focus-visible:opacity-100"
                      disabled={Boolean(busy)}
                      onClick={() => runRoutineNow(bot, routine)}
                    >
                      <PlayIcon className="size-3" />
                      Run
                    </Button>
                  </li>
                );
              })}
            </ul>
          )
        ) : bots.length === 0 ? (
          <div className="mt-14 flex flex-col items-center gap-3 text-center">
            <BotIcon className="size-6 text-muted-soft" />
            <div className="flex flex-col gap-1">
              <p className="type-body font-medium text-ink">No bots yet</p>
              <p className="type-small text-muted-ink">
                Create a bot to handle recurring work or monitor tasks for you.
              </p>
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="mt-1 gap-1.5"
              onClick={onNewBot}
            >
              <PlusIcon className="size-3.5" />
              New bot
            </Button>
          </div>
        ) : filteredTree.length === 0 ? (
          <div className="mt-12 flex flex-col items-center gap-2 text-center">
            <p className="type-small text-muted-ink">
              No bots match &ldquo;{query.trim()}&rdquo;.
            </p>
          </div>
        ) : (
          <ul className="mt-3 flex flex-col">
            {filteredTree.map(({bot, depth}, idx) => {
              const thread = threadById.get(bot.threadId);
              const state = botState(bot, thread, waitingMap);
              const statusText =
                (state === 'working' ? botsView?.status?.[bot.id] : null) ??
                botsView?.last?.[bot.id] ??
                bot.job;

              const prevDepth = idx > 0 ? filteredTree[idx - 1]!.depth : 0;
              const nextDepth =
                idx + 1 < filteredTree.length
                  ? filteredTree[idx + 1]!.depth
                  : 0;

              const isChild = depth > 0;
              const isLastChild = isChild && nextDepth < depth;
              const startsNewGroup = idx > 0 && depth === 0 && prevDepth > 0;

              return (
                <li
                  key={bot.id}
                  className={cn(
                    'group/row relative flex items-center gap-3.5 rounded-(--radius-md) transition-colors hover:bg-floor-hover/60',
                    isChild ? 'py-2 pr-2.5' : 'px-2.5 py-2.5',
                    startsNewGroup && 'mt-2',
                  )}
                  style={isChild ? {paddingLeft: 10 + depth * 36} : undefined}
                >
                  {isChild && (
                    <span
                      aria-hidden="true"
                      style={{left: 22 + (depth - 1) * 36}}
                      className={cn(
                        'pointer-events-none absolute top-0 w-px bg-muted-soft/35',
                        isLastChild ? 'bottom-1/2' : 'bottom-0',
                      )}
                    />
                  )}
                  {isChild && (
                    <span
                      aria-hidden="true"
                      style={{left: 22 + (depth - 1) * 36}}
                      className="pointer-events-none absolute top-1/2 h-px w-3.5 bg-muted-soft/35"
                    />
                  )}

                  <button
                    type="button"
                    onClick={() => onSelectBot(bot)}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-3.5 text-left"
                  >
                    <BotFace
                      face={bot.face}
                      shape={bot.shape}
                      mood={state === 'waiting' ? 'waiting' : moodOf(thread)}
                      size={isChild ? 20 : 24}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={cn(
                            'truncate type-small font-medium text-ink',
                            bot.muted && 'text-muted-ink',
                          )}
                        >
                          {bot.name}
                        </span>
                        {bot.muted && (
                          <VolumeXIcon className="size-3 shrink-0 text-muted-soft" />
                        )}
                        <StatusDot
                          state={state}
                          waitingTooltip={
                            (waitingMap.get(bot.id)
                              ? waitingLabel(waitingMap.get(bot.id)!, false)
                              : null) ?? 'Needs input'
                          }
                        />
                      </div>
                      <p className="mt-0.5 truncate type-small text-muted-ink">
                        {statusText}
                      </p>
                    </div>
                  </button>

                  <div className="flex shrink-0 items-center gap-2">
                    {state === 'waiting' ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 px-2.5 type-caption text-ink"
                        onClick={() => onSelectBot(bot)}
                      >
                        Answer
                      </Button>
                    ) : (
                      <>
                        <span className="type-caption text-muted-soft tabular-nums transition-opacity group-hover/row:opacity-0">
                          {thread ? relativeTime(thread.updatedAt) : ''}
                        </span>
                        <button
                          type="button"
                          onClick={e => {
                            e.stopPropagation();
                            onEditBot(bot);
                          }}
                          aria-label={`Configure ${bot.name}`}
                          className="absolute right-2 flex size-7 cursor-pointer items-center justify-center rounded-(--radius-md) text-muted-ink opacity-0 transition-opacity hover:bg-floor-hover hover:text-ink group-hover/row:opacity-100 focus-visible:opacity-100"
                        >
                          <SettingsIcon className="size-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
