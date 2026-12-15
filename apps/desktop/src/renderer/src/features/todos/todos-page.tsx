import type {TodoItem, TodoSourceId} from '@n8n-loop/protocol/host-api/todos';
import type {Project} from '@n8n-loop/protocol/host-api/types';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {SpinnerIcon} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {NEED_DOT} from '@/features/sidebar';

import {SourceIcon} from './source-icons';

const EMPTY_SOURCES: NonNullable<TodosState['snapshot']>['sources'] = [];
const EMPTY_TASKS: TodoItem[] = [];
import {SourcesDialog} from './sources-dialog';
import {TaskDetailPanel} from './task-detail-panel';
import type {TodosState} from './use-todos';

function WorkflowRing({
  type,
}: {
  type: NonNullable<TodoItem['remoteStatus']>['type'] | undefined;
}) {
  switch (type) {
    case 'completed':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6" fill="#5E6AD2" />
          <path
            d="M5.5 8.1L7.2 9.8L10.6 6.3"
            stroke="#fff"
            strokeWidth="1.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );
    case 'started':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
          <circle cx="8" cy="8" r="6" stroke="#F59E0B" strokeWidth="1.5" />
          <path d="M8 2a6 6 0 0 1 6 6H8V2Z" fill="#F59E0B" />
        </svg>
      );
    case 'canceled':
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            strokeWidth="1.4"
            className="text-muted-soft"
          />
          <path
            d="M5.8 5.8l4.4 4.4M10.2 5.8l-4.4 4.4"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeLinecap="round"
            className="text-muted-soft"
          />
        </svg>
      );
    default:
      return (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
          <circle
            cx="8"
            cy="8"
            r="6"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeDasharray={type === 'backlog' ? '2.5 2.5' : undefined}
            className="text-muted-ink"
          />
        </svg>
      );
  }
}

function TaskCompletionControl({
  task,
  onToggle,
}: {
  task: TodoItem;
  onToggle: (e: React.MouseEvent) => void;
}) {
  if (task.capabilities.completionMode === 'workflow') {
    return (
      <button
        type="button"
        onClick={onToggle}
        title={task.remoteStatus?.label ?? 'Change status'}
        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full transition-transform hover:scale-105"
      >
        <WorkflowRing type={task.remoteStatus?.type} />
      </button>
    );
  }

  if (task.capabilities.completionMode === 'dismiss') {
    return (
      <button
        type="button"
        onClick={onToggle}
        title={task.dismissed ? 'Restore to Loop' : 'Dismiss from Loop'}
        className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-hairline-strong text-muted-soft transition-colors hover:border-ink-muted hover:text-ink"
      >
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
          <path
            d="M3 6h6"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
          />
        </svg>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={task.completed ? 'Mark incomplete' : 'Mark complete'}
      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
        task.completed
          ? 'border-cta bg-cta text-white'
          : 'border-hairline-strong hover:border-cta'
      }`}
    >
      {task.completed && (
        <svg width="10" height="10" viewBox="0 0 12 12" fill="none">
          <path
            d="M2.5 6.2L5 8.6L9.5 3.6"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
    </button>
  );
}

function TaskRow({
  task,
  selected,
  onSelect,
  onToggle,
  onRunInLoop,
}: {
  task: TodoItem;
  selected: boolean;
  onSelect: () => void;
  onToggle: () => void;
  onRunInLoop: () => void;
}) {
  const needsDot =
    task.thread?.state === 'needs-input'
      ? NEED_DOT.waiting
      : task.thread?.state === 'review'
        ? NEED_DOT.unread
        : task.thread?.state === 'failed'
          ? NEED_DOT.failed
          : null;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group flex items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors ${
        selected ? 'bg-surface-card ring-1 ring-ink/10' : 'hover:bg-floor-hover'
      }`}
    >
      <TaskCompletionControl
        task={task}
        onToggle={e => {
          e.stopPropagation();
          onToggle();
        }}
      />

      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <span
            className={`truncate text-[13.5px] leading-snug ${
              task.completed || task.dismissed
                ? 'text-muted-soft line-through'
                : 'text-ink'
            }`}
          >
            {task.title}
          </span>
        </div>

        {/* Second line only when Loop is involved or metadata adds value */}
        {task.thread && (
          <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted-ink">
            {task.thread.state === 'running' ? (
              <SpinnerIcon size={11} className="shrink-0 text-sky-400" />
            ) : needsDot ? (
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${needsDot}`}
              />
            ) : null}
            <span className="truncate">
              {task.thread.state === 'running'
                ? 'Loop is working...'
                : task.thread.state === 'needs-input'
                  ? 'Loop needs your input'
                  : task.thread.state === 'review'
                    ? task.thread.summary || 'Ready to review in Loop'
                    : task.thread.state === 'failed'
                      ? 'Loop thread failed'
                      : task.thread.summary || 'Linked to Loop thread'}
            </span>
          </div>
        )}
      </div>

      {/* Right side: subtle metadata & hover Run button */}
      <div className="flex shrink-0 items-center gap-2 pt-0.5">
        {!task.thread && !task.completed && !task.dismissed && (
          <button
            type="button"
            onClick={e => {
              e.stopPropagation();
              onRunInLoop();
            }}
            className="hidden rounded-md border border-hairline bg-surface px-2 py-0.5 text-[11px] font-medium text-muted-ink transition-colors hover:border-hairline-strong hover:text-ink group-hover:inline-flex"
          >
            Run
          </button>
        )}

        {task.key && (
          <span className="font-mono text-[11px] text-muted-soft">
            {task.key}
          </span>
        )}

        {task.plannedFor && task.plannedFor !== 'today' && (
          <span className="text-[11px] text-muted-soft">
            {task.plannedFor === 'tomorrow' ? 'Tomorrow' : task.plannedFor}
          </span>
        )}

        {task.source !== 'local' && (
          <SourceIcon
            source={task.source}
            size={13}
            className="text-muted-soft"
          />
        )}
      </div>
    </div>
  );
}

export function TodosPage({
  todos,
  projects,
  defaultProjectId,
  onOpenThread,
  onOpenMcpSettings,
}: {
  todos: TodosState;
  projects: Project[];
  defaultProjectId: string | null;
  onOpenThread: (threadId: string) => void;
  onOpenMcpSettings: () => void;
}) {
  const {
    snapshot,
    loading,
    error,
    view,
    sourcesOpen,
    setSourcesOpen,
    sync,
    create,
    update,
    remove,
    runInLoop,
    reply,
    moveThread,
    unlinkThread,
    postComment,
    updateSource,
  } = todos;

  const [onlyLoop, setOnlyLoop] = useState(false);
  const [showCompleted, setShowCompleted] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [createSourceOverride, setCreateSourceOverride] =
    useState<TodoSourceId | null>(null);

  const [creating, setCreating] = useState(false);
  const [undoToast, setUndoToast] = useState<{
    id: string;
    label: string;
    revert: () => Promise<void>;
  } | null>(null);

  const composerRef = useRef<HTMLInputElement>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const sources = snapshot?.sources ?? EMPTY_SOURCES;
  const tasks = snapshot?.tasks ?? EMPTY_TASKS;

  const writableSources = useMemo(
    () =>
      sources.filter(
        s => s.capabilities.canCreate && s.connected && s.config.enabled,
      ),
    [sources],
  );

  const defaultCreateSource: TodoSourceId = useMemo(() => {
    if (view.startsWith('source:')) {
      const id = view.slice('source:'.length) as TodoSourceId;
      if (writableSources.some(s => s.id === id)) return id;
    }

    return 'local';
  }, [view, writableSources]);

  const createSource: TodoSourceId =
    createSourceOverride &&
    writableSources.some(s => s.id === createSourceOverride)
      ? createSourceOverride
      : defaultCreateSource;

  const filteredTasks = useMemo(() => {
    return tasks.filter(t => {
      const isDone = t.completed || Boolean(t.dismissed);
      if (!showCompleted && isDone) return false;
      if (onlyLoop && !t.thread) return false;

      if (view === 'today') {
        if (isDone) return showCompleted;

        return (
          t.plannedFor === 'today' ||
          t.thread?.state === 'needs-input' ||
          t.thread?.state === 'review' ||
          t.thread?.state === 'running'
        );
      }

      if (view.startsWith('source:')) {
        const srcId = view.slice('source:'.length);

        return t.source === srcId;
      }

      return true;
    });
  }, [tasks, view, onlyLoop, showCompleted]);

  const attentionTasks = useMemo(
    () =>
      filteredTasks.filter(
        t =>
          !t.completed &&
          !t.dismissed &&
          (t.thread?.state === 'needs-input' ||
            t.thread?.state === 'review' ||
            t.thread?.state === 'failed'),
      ),
    [filteredTasks],
  );

  const regularTasks = useMemo(() => {
    if (view !== 'today' || attentionTasks.length === 0) return filteredTasks;
    const attnIds = new Set(attentionTasks.map(t => t.id));

    return filteredTasks.filter(t => !attnIds.has(t.id));
  }, [filteredTasks, attentionTasks, view]);

  const orderedIds = useMemo(
    () =>
      view === 'today' && attentionTasks.length > 0
        ? [...attentionTasks.map(t => t.id), ...regularTasks.map(t => t.id)]
        : regularTasks.map(t => t.id),
    [view, attentionTasks, regularTasks],
  );

  const selectedTask = useMemo(
    () => tasks.find(t => t.id === selectedId) ?? null,
    [tasks, selectedId],
  );

  const showUndo = useCallback(
    (id: string, label: string, revert: () => Promise<void>) => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
      setUndoToast({id, label, revert});
      undoTimerRef.current = setTimeout(() => setUndoToast(null), 5000);
    },
    [],
  );

  const handleToggleTask = useCallback(
    async (task: TodoItem) => {
      if (task.capabilities.completionMode === 'dismiss') {
        const nextDismissed = !task.dismissed;
        await update({id: task.id, dismissed: nextDismissed});

        if (nextDismissed) {
          showUndo(task.id, 'Dismissed from Loop', async () => {
            await update({id: task.id, dismissed: false});
          });
        }

        return;
      }

      const nextDone = !task.completed;
      await update({id: task.id, completed: nextDone});

      if (nextDone) {
        showUndo(task.id, 'Marked as done', async () => {
          await update({id: task.id, completed: false});
        });
      }
    },
    [update, showUndo],
  );

  const handleCreate = async (alsoRunInLoop: boolean) => {
    const title = draftTitle.trim();
    if (!title || creating) return;
    setCreating(true);

    try {
      const created = await create({
        title,
        source: createSource,
        plannedFor: view === 'today' ? 'today' : null,
        projectId: defaultProjectId,
        runInLoop: alsoRunInLoop,
      });

      setDraftTitle('');

      if (alsoRunInLoop) {
        setSelectedId(created.id);
      }
    } finally {
      setCreating(false);
    }
  };

  // Keyboard navigation when not typing in an input/textarea/select
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const isEditing =
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        (e.target as HTMLElement | null)?.isContentEditable;

      if (e.key === 'Escape' && selectedId) {
        setSelectedId(null);

        return;
      }

      if (isEditing || e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'c') {
        e.preventDefault();
        composerRef.current?.focus();

        return;
      }

      if (e.key === 'j' || e.key === 'ArrowDown') {
        if (orderedIds.length === 0) return;
        e.preventDefault();
        const idx = selectedId ? orderedIds.indexOf(selectedId) : -1;
        const next = orderedIds[Math.min(orderedIds.length - 1, idx + 1)];
        if (next) setSelectedId(next);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        if (orderedIds.length === 0) return;
        e.preventDefault();
        const idx = selectedId
          ? orderedIds.indexOf(selectedId)
          : orderedIds.length;

        const prev = orderedIds[Math.max(0, idx - 1)];
        if (prev) setSelectedId(prev);
      } else if (e.key === ' ' && selectedTask) {
        e.preventDefault();
        void handleToggleTask(selectedTask);
      }
    };

    window.addEventListener('keydown', onKeyDown);

    return () => window.removeEventListener('keydown', onKeyDown);
  }, [orderedIds, selectedId, selectedTask, handleToggleTask]);

  const viewTitle = useMemo(() => {
    if (view === 'today') return 'Today';
    if (view === 'all') return 'All tasks';
    const srcId = view.slice('source:'.length);

    return sources.find(s => s.id === srcId)?.label ?? 'Tasks';
  }, [view, sources]);

  return (
    <div className="relative flex h-full min-h-0 flex-1 overflow-hidden bg-canvas">
      {/* Main centered column */}
      <div className="flex min-w-0 flex-1 flex-col overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[700px] flex-1 flex-col px-6 py-7">
          {/* Header */}
          <div className="mb-5 flex items-center justify-between gap-3">
            <h1 className="text-[20px] font-semibold tracking-tight text-ink">
              {viewTitle}
            </h1>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setOnlyLoop(v => !v)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  onlyLoop
                    ? 'bg-cta/15 text-cta'
                    : 'text-muted-ink hover:bg-floor-hover hover:text-ink'
                }`}
              >
                With Loop
              </button>
              <button
                type="button"
                onClick={() => setShowCompleted(v => !v)}
                className={`rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${
                  showCompleted
                    ? 'bg-surface-card text-ink'
                    : 'text-muted-ink hover:bg-floor-hover hover:text-ink'
                }`}
              >
                Completed
              </button>
              <Button
                size="xs"
                variant="ghost"
                disabled={snapshot?.syncing}
                onClick={() => void sync()}
                title="Sync connected task sources"
              >
                {snapshot?.syncing ? (
                  <SpinnerIcon size={12} />
                ) : (
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none">
                    <path
                      d="M13.5 8a5.5 5.5 0 1 1-1.4-3.65M13.5 2.5v2.5H11"
                      stroke="currentColor"
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </svg>
                )}
                Sync
              </Button>
            </div>
          </div>

          {/* Inline composer */}
          <div className="mb-5 flex items-center gap-2 rounded-lg border border-hairline bg-surface-card px-3 py-2 focus-within:border-hairline-strong">
            <svg
              width="14"
              height="14"
              viewBox="0 0 16 16"
              fill="none"
              className="shrink-0 text-muted-soft"
            >
              <path
                d="M8 3.5v9M3.5 8h9"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
            <input
              ref={composerRef}
              type="text"
              value={draftTitle}
              disabled={creating}
              onChange={e => setDraftTitle(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void handleCreate(true);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleCreate(false);
                }
              }}
              placeholder="Add a task..."
              className="flex-1 bg-transparent text-[13.5px] text-ink outline-none placeholder:text-muted-soft"
            />

            {writableSources.length > 1 && (
              <select
                value={createSource}
                onChange={e =>
                  setCreateSourceOverride(e.target.value as TodoSourceId)
                }
                className="rounded border border-hairline bg-surface px-1.5 py-0.5 text-[11px] text-muted-ink outline-none"
              >
                {writableSources.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            )}

            {draftTitle.trim() && (
              <div className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={creating}
                  onClick={() => void handleCreate(false)}
                >
                  Add
                </Button>
                <Button
                  size="xs"
                  disabled={creating}
                  onClick={() => void handleCreate(true)}
                  title="Create and run in Loop (Cmd+Enter)"
                >
                  Run in Loop
                </Button>
              </div>
            )}
          </div>

          {error && (
            <div className="mb-4 rounded-md border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[12px] text-rose-300">
              {error}
            </div>
          )}

          {/* Task list */}
          {loading && !snapshot ? (
            <div className="flex items-center gap-2 py-12 text-[13px] text-muted-soft">
              <SpinnerIcon size={14} />
              Loading tasks...
            </div>
          ) : filteredTasks.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center py-16 text-center">
              <p className="text-[14px] font-medium text-muted-ink">
                {view === 'today'
                  ? 'Nothing planned for today'
                  : 'No tasks yet'}
              </p>
              <p className="mt-1 max-w-[320px] text-[12.5px] text-muted-soft">
                Add a task above, or connect Todoist, Linear, GitHub, Notion, or
                Apple Reminders in Task sources.
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSourcesOpen(true)}
                className="mt-4"
              >
                Manage sources
              </Button>
            </div>
          ) : (
            <div className="space-y-5">
              {view === 'today' && attentionTasks.length > 0 && (
                <section>
                  <h2 className="mb-1.5 px-3 text-[11px] font-medium uppercase tracking-wide text-amber-400/90">
                    Needs your attention
                  </h2>
                  <div className="space-y-0.5">
                    {attentionTasks.map(task => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        selected={task.id === selectedId}
                        onSelect={() => setSelectedId(task.id)}
                        onToggle={() => void handleToggleTask(task)}
                        onRunInLoop={() => {
                          setSelectedId(task.id);
                          void runInLoop(task.id);
                        }}
                      />
                    ))}
                  </div>
                </section>
              )}

              {regularTasks.length > 0 && (
                <section>
                  {view === 'today' && attentionTasks.length > 0 && (
                    <h2 className="mb-1.5 px-3 text-[11px] font-medium uppercase tracking-wide text-muted-soft">
                      To do
                    </h2>
                  )}
                  <div className="space-y-0.5">
                    {regularTasks.map(task => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        selected={task.id === selectedId}
                        onSelect={() => setSelectedId(task.id)}
                        onToggle={() => void handleToggleTask(task)}
                        onRunInLoop={() => {
                          setSelectedId(task.id);
                          void runInLoop(task.id);
                        }}
                      />
                    ))}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Dismissible right detail panel */}
      {selectedTask && (
        <TaskDetailPanel
          key={selectedTask.id}
          task={selectedTask}
          projects={projects}
          onClose={() => setSelectedId(null)}
          onUpdate={update}
          onDelete={remove}
          onRunInLoop={runInLoop}
          onReply={reply}
          onMoveThread={moveThread}
          onUnlinkThread={unlinkThread}
          onPostComment={postComment}
          onOpenThread={onOpenThread}
        />
      )}

      {/* Undo toast */}
      {undoToast && (
        <div className="absolute bottom-5 left-6 z-30 flex items-center gap-3 rounded-lg border border-hairline bg-surface-card px-3.5 py-2 text-[12.5px] text-ink shadow-lg">
          <span>{undoToast.label}</span>
          <button
            type="button"
            onClick={() => {
              const fn = undoToast.revert;
              setUndoToast(null);
              void fn();
            }}
            className="font-medium text-cta hover:underline"
          >
            Undo
          </button>
        </div>
      )}

      {/* Task sources dialog */}
      <SourcesDialog
        open={sourcesOpen}
        onOpenChange={setSourcesOpen}
        sources={sources}
        onUpdateSource={updateSource}
        onSync={sync}
        onOpenMcpSettings={onOpenMcpSettings}
      />
    </div>
  );
}
