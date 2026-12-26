import type {Bot} from '@n8n-werk/protocol/host-api/bots';
import type {Project, ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {
  ChevronRightIcon,
  ClockIcon,
  EllipsisIcon,
  PlusIcon,
  Settings2Icon,
} from 'lucide-react';
import {memo, type ReactNode} from 'react';

import {BotFace} from '@/features/bots/bot-face';
import {moodOf} from '@/features/bots/bot-palette';
import {ProjectTile} from '@/features/projects';
import {NEED_DOT} from '@/features/sidebar/thread-needs';
import {relativeTime} from '@/lib/relative-time';
import {cn} from '@/lib/utils';

import {formatBotSchedule, STATUS_LABEL, threadStateKey} from './mobile-types';

/** Full-bleed Linear-style thread row with icon-only status dot. */
export const MobileThreadRow = memo(function MobileThreadRow({
  thread,
  project,
  worktreeName,
  showProject = true,
  readOnly = false,
  divider = true,
  onOpen,
  onActions,
}: {
  thread: ThreadSummary;
  project?: Project;
  worktreeName?: string;
  showProject?: boolean;
  readOnly?: boolean;
  divider?: boolean;
  onOpen: (threadId: string) => void;
  onActions?: (thread: ThreadSummary) => void;
}) {
  const stateKey = threadStateKey(thread);
  const title =
    thread.title && thread.title !== 'New thread' ? thread.title : 'New thread';

  const isHighlighted =
    stateKey === 'waiting' || stateKey === 'failed' || stateKey === 'unread';

  return (
    <div
      data-archive-row={thread.id}
      className="group relative flex w-full min-w-0 items-center overflow-hidden transition-colors active:bg-floor-hover"
    >
      {divider && (
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute right-4 bottom-0 h-px bg-hairline-soft',
            showProject ? 'left-[56px]' : 'left-4',
          )}
        />
      )}

      <button
        type="button"
        onClick={() => onOpen(thread.id)}
        className={cn(
          'flex min-w-0 flex-1 items-center gap-3 py-3 pl-4 text-left',
          onActions ? 'pr-1' : 'pr-4',
        )}
      >
        {showProject && (
          <div className="relative shrink-0">
            {project ? (
              <ProjectTile icon={project.icon} size={28} />
            ) : (
              <span className="flex size-7 items-center justify-center rounded-lg bg-floor text-[11px] font-semibold text-muted-ink">
                #
              </span>
            )}
          </div>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={cn(
                'truncate text-[14px] leading-[1.35]',
                isHighlighted
                  ? 'font-semibold text-ink'
                  : 'font-medium text-ink/90',
              )}
            >
              {title}
            </span>
            <span className="shrink-0 text-[11.5px] text-muted-soft tabular-nums">
              {relativeTime(thread.updatedAt)}
            </span>
          </div>

          <div className="mt-1 flex items-center gap-1.5">
            {showProject && project && (
              <span className="truncate text-[12px] text-muted-ink">
                {project.name}
              </span>
            )}
            {worktreeName && (
              <>
                {showProject && project && (
                  <span className="text-[11px] text-muted-soft">·</span>
                )}
                <span className="truncate font-mono text-[11.5px] text-muted-soft">
                  {worktreeName}
                </span>
              </>
            )}
            {!showProject && !worktreeName && (
              <span className="truncate font-mono text-[11.5px] text-muted-soft">
                {thread.placement === 'cloud' ? 'cloud' : 'local'}
              </span>
            )}

            {stateKey ? (
              <span
                className={cn('ml-auto shrink-0', NEED_DOT[stateKey])}
                title={STATUS_LABEL[stateKey]}
                aria-label={STATUS_LABEL[stateKey]}
              />
            ) : readOnly ? (
              <span className="ml-auto shrink-0 text-[11px] text-muted-soft">
                Read-only
              </span>
            ) : null}
          </div>
        </div>
      </button>

      {onActions && (
        <button
          type="button"
          aria-label={`Thread actions for ${title}`}
          onClick={() => onActions(thread)}
          className="mr-1.5 flex size-10 shrink-0 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-floor hover:text-ink active:bg-floor-hover"
        >
          <EllipsisIcon size={16} />
        </button>
      )}
    </div>
  );
});

/** Clean full-bleed project row: tile, name, thread count, icon-only status dot, quick +. */
export const MobileProjectRow = memo(function MobileProjectRow({
  project,
  threadCount,
  statusDot,
  divider = true,
  onOpen,
  onNewThread,
}: {
  project: Project;
  threadCount: number;
  statusDot: string | null;
  divider?: boolean;
  onOpen: (projectId: string) => void;
  onNewThread: (projectId: string) => void;
}) {
  return (
    <div className="relative flex items-center transition-colors active:bg-floor-hover">
      {divider && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-4 bottom-0 left-[60px] h-px bg-hairline-soft"
        />
      )}
      <button
        type="button"
        onClick={() => onOpen(project.id)}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pr-2 pl-4 text-left"
      >
        <div className="shrink-0">
          <ProjectTile icon={project.icon} size={32} />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[14.5px] font-semibold text-ink">
              {project.name}
            </span>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-muted-ink">
            <span>
              {threadCount} {threadCount === 1 ? 'thread' : 'threads'}
            </span>
          </div>
        </div>

        {statusDot && <span className={cn('shrink-0', statusDot)} />}

        <ChevronRightIcon size={15} className="shrink-0 text-muted-soft" />
      </button>

      <button
        type="button"
        aria-label={`New thread in ${project.name}`}
        onClick={() => onNewThread(project.id)}
        className="mr-2 flex size-10 shrink-0 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-floor hover:text-ink active:bg-floor-hover"
      >
        <PlusIcon size={16} />
      </button>
    </div>
  );
});

/** Slack DM-style bot row with status dot, schedule badge, and 2-line preview. */
export const MobileBotRow = memo(function MobileBotRow({
  bot,
  thread,
  divider = true,
  onOpen,
  onSettings,
}: {
  bot: Bot;
  thread?: ThreadSummary;
  divider?: boolean;
  onOpen: (bot: Bot) => void;
  onSettings?: (bot: Bot) => void;
}) {
  const mood = moodOf(thread);
  const stateKey = thread ? threadStateKey(thread) : null;
  const schedule = formatBotSchedule(bot);
  const liveStatus =
    stateKey === 'waiting'
      ? 'Needs your approval'
      : stateKey === 'running'
        ? 'Working on a request…'
        : null;

  const preview = liveStatus ?? bot.job?.trim() ?? 'Ready to help';

  return (
    <div className="relative flex items-center transition-colors active:bg-floor-hover">
      {divider && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-4 bottom-0 left-[68px] h-px bg-hairline-soft"
        />
      )}
      <button
        type="button"
        onClick={() => onOpen(bot)}
        className="flex min-w-0 flex-1 items-center gap-3 py-3 pr-1 pl-4 text-left"
      >
        <div className="relative shrink-0">
          <BotFace face={bot.face} mood={mood} size={40} />
          {stateKey && (
            <span
              className={cn(
                'absolute -right-0.5 -bottom-0.5 ring-2 ring-surface',
                NEED_DOT[stateKey],
              )}
              title={STATUS_LABEL[stateKey]}
            />
          )}
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span
              className={cn(
                'truncate text-[14.5px]',
                stateKey === 'waiting' ||
                  stateKey === 'failed' ||
                  stateKey === 'unread'
                  ? 'font-semibold text-ink'
                  : 'font-medium text-ink',
              )}
            >
              {bot.name}
            </span>
            {thread?.updatedAt && (
              <span className="shrink-0 text-[11.5px] text-muted-soft tabular-nums">
                {relativeTime(thread.updatedAt)}
              </span>
            )}
          </div>
          <p
            className={cn(
              'mt-0.5 line-clamp-2 text-[12.5px] leading-[1.35]',
              liveStatus
                ? stateKey === 'waiting'
                  ? 'font-medium text-attention-ink'
                  : 'font-medium text-ink'
                : 'text-muted-ink',
            )}
          >
            {preview}
          </p>
          {schedule && (
            <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-soft">
              <ClockIcon size={10} />
              <span>{schedule}</span>
            </div>
          )}
        </div>
      </button>

      {onSettings && (
        <button
          type="button"
          aria-label={`${bot.name} settings`}
          onClick={() => onSettings(bot)}
          className="mr-2 flex size-10 shrink-0 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-floor hover:text-ink active:bg-floor-hover"
        >
          <Settings2Icon size={16} />
        </button>
      )}
    </div>
  );
});

/** Full-bleed settings/navigation row for the More tab (48px+ touch target). */
export const MoreRow = memo(function MoreRow({
  icon,
  label,
  subtitle,
  trailing,
  divider = true,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  subtitle?: string;
  trailing?: ReactNode;
  divider?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative flex w-full items-center gap-3 px-4 py-3 text-left transition-colors active:bg-floor-hover"
    >
      {divider && (
        <span
          aria-hidden
          className="pointer-events-none absolute right-4 bottom-0 left-[60px] h-px bg-hairline-soft"
        />
      )}
      <span className="flex size-8 shrink-0 items-center justify-center rounded-[8px] bg-floor text-muted-ink">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px] font-medium text-ink">
          {label}
        </span>
        {subtitle && (
          <span className="truncate text-[12px] text-muted-ink">
            {subtitle}
          </span>
        )}
      </span>
      {trailing}
      <ChevronRightIcon size={15} className="shrink-0 text-muted-soft" />
    </button>
  );
});
