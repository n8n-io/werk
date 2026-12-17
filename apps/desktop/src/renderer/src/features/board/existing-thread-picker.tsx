import type {Project, ThreadSummary} from '@n8n-loop/protocol/host-api/types';
import {FileInputIcon} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {
  CommandFooter,
  CommandNote,
  CommandSearch,
  commandPanelClass,
} from '@/components/ui/command';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {isPlainProject} from '@/features/sidebar/project-places';
import {hasMark} from '@/features/sidebar/thread-needs';
import {threadPlace} from '@/features/sidebar/thread-place';
import {ThreadStatusMark} from '@/features/sidebar/thread-row';
import {cachedWorktreeStatus} from '@/features/sidebar/use-worktree-status';
import {relativeTime} from '@/lib/relative-time';
import {cn} from '@/lib/utils';

type ThreadState =
  | 'waiting'
  | 'failed'
  | 'interrupted'
  | 'running'
  | 'unread'
  | 'idle';

function stateOf(t: ThreadSummary): ThreadState {
  if (t.status === 'waiting') return 'waiting';
  if (t.failed) return 'failed';
  if (t.interrupted) return 'interrupted';
  if (t.status === 'running') return 'running';
  if (t.unread) return 'unread';

  return 'idle';
}

const STATE_RANK: Record<ThreadState, number> = {
  waiting: 0,
  failed: 1,
  interrupted: 2,
  running: 3,
  unread: 4,
  idle: 5,
};

function threadStatus(thread: ThreadSummary): {label: string; tone: string} {
  if (thread.status === 'running')
    return {label: 'Running', tone: 'text-muted-soft'};
  if (thread.status === 'waiting')
    return {label: 'Needs input', tone: 'font-medium text-attention-ink'};
  if (thread.failed) return {label: 'Failed', tone: 'font-medium text-danger'};
  if (thread.interrupted)
    return {label: 'Interrupted', tone: 'font-medium text-danger'};
  if (thread.unread) return {label: 'Finished', tone: 'text-muted-soft'};

  return {
    label: 'Idle',
    tone: 'text-muted-soft dark:text-[color-mix(in_oklch,var(--color-muted-soft)_86%,var(--color-floor))]',
  };
}

function importedSourceLabel(thread: ThreadSummary): string | null {
  const imported = thread.imported;
  if (!imported) return null;

  if (imported.source?.kind === 'agent-session')
    return imported.source.agent === 'claude' ? 'Claude Code' : 'Codex';

  return 'Imported';
}

/**
 * Popover picker for sending an existing off-board thread to the board.
 * Styled after the workspace threads list view (title, status, place/branch, status mark, relative time)
 * with search and keyboard navigation.
 */
export function ExistingThreadPicker({
  project,
  threads,
  onSelect,
}: {
  project: Project;
  threads: ThreadSummary[];
  onSelect: (threadId: string) => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const localStatus = cachedWorktreeStatus(project.id, 'local');
  const plain = isPlainProject(localStatus, project);
  const localBranch = plain ? null : (localStatus?.branch ?? 'Local');
  const cloudBranch = cachedWorktreeStatus(project.id, 'cloud')?.branch ?? null;

  const needle = query.trim().toLowerCase();

  const items = useMemo(() => {
    const withPlace = threads.map(thread => ({
      thread,
      place: threadPlace(thread, project, localBranch, cloudBranch),
    }));

    const filtered = needle
      ? withPlace.filter(
          ({thread, place}) =>
            thread.title.toLowerCase().includes(needle) ||
            (place?.label.toLowerCase().includes(needle) ?? false),
        )
      : withPlace;

    return filtered.sort(
      (a, b) =>
        STATE_RANK[stateOf(a.thread)] - STATE_RANK[stateOf(b.thread)] ||
        b.thread.updatedAt - a.thread.updatedAt,
    );
  }, [threads, project, localBranch, cloudBranch, needle]);

  const at = items.length > 0 ? Math.min(active, items.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector(`[data-item="${at}"]`)
      ?.scrollIntoView({block: 'nearest'});
  }, [at, open]);

  function pick(threadId: string) {
    setOpen(false);
    onSelect(threadId);
  }

  return (
    <Popover
      open={open}
      onOpenChange={next => {
        setOpen(next);

        if (next) {
          setQuery('');
          setActive(0);
        }
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8"
            title="Send an existing thread to the board"
          />
        }
      >
        Existing thread
      </PopoverTrigger>
      <PopoverContent
        aria-label="Choose a thread"
        align="end"
        sideOffset={6}
        className={cn(commandPanelClass, 'w-[380px]')}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            setOpen(false);
          }
        }}
      >
        <CommandSearch
          autoFocus
          value={query}
          onChange={e => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              if (items.length === 0) return;
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setActive((at + step + items.length) % items.length);
            } else if (e.key === 'Enter') {
              const target = items[at];
              if (!target) return;
              e.preventDefault();
              pick(target.thread.id);
            }
          }}
          placeholder="Search threads…"
          aria-label="Search existing threads"
        />

        <div ref={listRef} className="max-h-80 overflow-y-auto p-1">
          {items.length === 0 ? (
            <CommandNote>
              {needle
                ? `No threads matching "${query.trim()}"`
                : 'No off-board threads'}
            </CommandNote>
          ) : (
            <ul className="flex flex-col gap-px">
              {items.map(({thread, place}, i) => {
                const mark = hasMark(thread);
                const needsYou = mark && thread.status !== 'running';
                const status = threadStatus(thread);
                const importedFrom = importedSourceLabel(thread);

                return (
                  <li key={thread.id}>
                    <button
                      type="button"
                      data-item={i}
                      data-active={i === at ? '' : undefined}
                      onMouseMove={() => i !== at && setActive(i)}
                      onClick={() => pick(thread.id)}
                      className="flex w-full cursor-pointer items-center gap-3 rounded-(--radius-sm) px-2.5 py-2 text-left outline-hidden transition-colors duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover data-active:bg-floor-hover"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span
                          className={cn(
                            'truncate type-small',
                            needsYou
                              ? 'font-semibold text-ink'
                              : 'font-normal text-prose',
                          )}
                        >
                          {thread.title}
                        </span>
                        <span className="flex min-w-0 items-center gap-1.5 type-caption">
                          <span className={cn('shrink-0', status.tone)}>
                            {status.label}
                          </span>
                          {place && (
                            <>
                              <span
                                aria-hidden
                                className="shrink-0 text-muted-soft"
                              >
                                ·
                              </span>
                              <span className="flex min-w-0 items-center gap-1 text-muted-soft">
                                <span className="flex shrink-0">
                                  {place.icon}
                                </span>
                                <span className="truncate font-mono text-[11px] tracking-[0.01em]">
                                  {place.label}
                                </span>
                              </span>
                            </>
                          )}
                          {importedFrom && (
                            <>
                              <span
                                aria-hidden
                                className="shrink-0 text-muted-soft"
                              >
                                ·
                              </span>
                              <span className="inline-flex shrink-0 items-center gap-1 text-muted-soft">
                                <FileInputIcon
                                  size={10.5}
                                  className="shrink-0"
                                />
                                <span>{importedFrom}</span>
                              </span>
                            </>
                          )}
                        </span>
                      </span>

                      <span className="flex shrink-0 items-center gap-2">
                        {mark && (
                          <span
                            className="flex size-4 items-center justify-center"
                            aria-label={status.label}
                          >
                            <ThreadStatusMark thread={thread} titled={false} />
                          </span>
                        )}
                        <span className="text-right type-caption text-muted-soft tabular-nums dark:text-[color-mix(in_oklch,var(--color-muted-soft)_90%,var(--color-floor))]">
                          {relativeTime(thread.updatedAt)}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <CommandFooter
          keys={[
            ['↵', 'Send to board'],
            ['esc', 'Close'],
          ]}
        />
      </PopoverContent>
    </Popover>
  );
}
