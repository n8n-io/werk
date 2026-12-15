import type {
  TodoChecklistItem,
  TodoItem,
  TodoPostCommentResult,
  TodoUpdateInput,
} from '@n8n-loop/protocol/host-api/todos';
import type {Project} from '@n8n-loop/protocol/host-api/types';
import {useEffect, useRef, useState} from 'react';

import {SpinnerIcon} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {ProjectGlyph} from '@/features/projects';
import {NEED_DOT} from '@/features/sidebar';

import {SourceIcon} from './source-icons';

function sourceName(source: TodoItem['source']): string {
  switch (source) {
    case 'local':
      return 'Loop';
    case 'todoist':
      return 'Todoist';
    case 'reminders':
      return 'Apple Reminders';
    case 'linear':
      return 'Linear';
    case 'github':
      return 'GitHub';
    case 'notion':
      return 'Notion';
    case 'gmail':
      return 'Gmail';
  }
}

function threadBadge(state: NonNullable<TodoItem['thread']>['state']) {
  switch (state) {
    case 'running':
      return {label: 'Running', dot: NEED_DOT.running, tone: 'text-sky-400'};
    case 'needs-input':
      return {
        label: 'Needs your input',
        dot: NEED_DOT.waiting,
        tone: 'text-amber-400',
      };
    case 'review':
      return {
        label: 'Ready to review',
        dot: NEED_DOT.unread,
        tone: 'text-emerald-400',
      };
    case 'failed':
      return {label: 'Failed', dot: NEED_DOT.failed, tone: 'text-rose-400'};
    default:
      return {label: 'Idle', dot: 'bg-ink-faint', tone: 'text-muted-ink'};
  }
}

export function TaskDetailPanel({
  task,
  projects,
  onClose,
  onUpdate,
  onDelete,
  onRunInLoop,
  onReply,
  onMoveThread,
  onUnlinkThread,
  onPostComment,
  onOpenThread,
}: {
  task: TodoItem;
  projects: Project[];
  onClose: () => void;
  onUpdate: (input: TodoUpdateInput) => Promise<TodoItem>;
  onDelete: (id: string) => Promise<void>;
  onRunInLoop: (
    id: string,
    projectId?: string,
    forceNew?: boolean,
  ) => Promise<TodoItem>;
  onReply: (id: string, text: string) => Promise<TodoItem>;
  onMoveThread: (id: string, targetProjectId: string) => Promise<TodoItem>;
  onUnlinkThread: (id: string) => Promise<TodoItem>;
  onPostComment: (id: string, body: string) => Promise<TodoPostCommentResult>;
  onOpenThread: (threadId: string) => void;
}) {
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [notesDraft, setNotesDraft] = useState(task.notes ?? '');
  const [replyText, setReplyText] = useState('');
  const [newStepText, setNewStepText] = useState('');
  const [showChecklist, setShowChecklist] = useState(task.checklist.length > 0);
  const [workspaceMenuOpen, setWorkspaceMenuOpen] = useState(false);
  const [draftCommentOpen, setDraftCommentOpen] = useState(false);
  const [draftCommentBody, setDraftCommentBody] = useState('');
  const [commentStatus, setCommentStatus] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (draftCommentOpen && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [draftCommentOpen]);

  const caps = task.capabilities;
  const activeProject = projects.find(
    p => p.id === (task.thread?.projectId ?? task.projectId),
  );

  const otherProjects = projects.filter(p => p.id !== activeProject?.id);
  const canMoveThread =
    Boolean(task.thread) &&
    task.thread?.status === 'idle' &&
    !task.thread?.hasWorktree;

  const runAction = async (fn: () => Promise<unknown>) => {
    setActionError(null);
    setBusy(true);

    try {
      await fn();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const commitTitle = () => {
    const trimmed = titleDraft.trim();
    if (!caps.editableFields.title || !trimmed || trimmed === task.title)
      return;
    void runAction(() => onUpdate({id: task.id, title: trimmed}));
  };

  const commitNotes = () => {
    if (!caps.editableFields.notes || notesDraft === (task.notes ?? '')) return;
    void runAction(() => onUpdate({id: task.id, notes: notesDraft}));
  };

  const saveChecklist = (next: TodoChecklistItem[]) => {
    void runAction(() => onUpdate({id: task.id, checklist: next}));
  };

  const addStep = () => {
    const text = newStepText.trim();
    if (!text) return;
    setNewStepText('');
    saveChecklist([
      ...task.checklist,
      {id: `step-${Date.now()}`, text, done: false},
    ]);
  };

  const openDraftComment = () => {
    const defaultBody = task.thread?.summary
      ? `Update from Loop:\n\n${task.thread.summary}`
      : `Update on ${task.key ?? task.title}:`;

    setDraftCommentBody(defaultBody);
    setCommentStatus(null);
    setDraftCommentOpen(true);
  };

  const handlePostComment = () => {
    const body = draftCommentBody.trim();
    if (!body) return;
    void runAction(async () => {
      const res = await onPostComment(task.id, body);

      if (res.ok) {
        setCommentStatus(`Posted to ${sourceName(task.source)}`);
        setDraftCommentOpen(false);
      } else {
        setActionError(res.error ?? 'Failed to post comment.');
      }
    });
  };

  const handleSendReply = () => {
    const text = replyText.trim();
    if (!text) return;
    setReplyText('');
    void runAction(() => onReply(task.id, text));
  };

  return (
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-hairline bg-surface-card">
      {/* Top bar */}
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-[12px] text-muted-ink">
          <SourceIcon source={task.source} size={14} className="shrink-0" />
          <span className="truncate font-medium text-ink">
            {task.key ?? sourceName(task.source)}
          </span>
          {task.url && (
            <a
              href={task.url}
              target="_blank"
              rel="noreferrer"
              className="text-[11px] text-muted-soft underline-offset-2 hover:text-ink hover:underline"
            >
              Open
            </a>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close detail panel"
          className="rounded p-1 text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
        >
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
            <path
              d="M4.5 4.5l7 7M11.5 4.5l-7 7"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </button>
      </div>

      {/* Scrollable body */}
      <div
        ref={scrollRef}
        className="flex-1 space-y-5 overflow-y-auto px-4 py-4"
      >
        {actionError && (
          <div className="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[12px] text-rose-300">
            {actionError}
          </div>
        )}

        {commentStatus && (
          <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-2 text-[12px] text-emerald-300">
            {commentStatus}
          </div>
        )}

        {/* Title & Notes */}
        <div className="space-y-2">
          {caps.editableFields.title ? (
            <textarea
              rows={2}
              value={titleDraft}
              onChange={e => setTitleDraft(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={e => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              className="w-full resize-none rounded-md bg-transparent text-[15px] font-semibold leading-snug text-ink outline-none focus:bg-floor-hover focus:px-1.5 focus:py-1"
            />
          ) : (
            <h2 className="text-[15px] font-semibold leading-snug text-ink">
              {task.title}
            </h2>
          )}

          {caps.editableFields.notes ? (
            <textarea
              rows={2}
              value={notesDraft}
              onChange={e => setNotesDraft(e.target.value)}
              onBlur={commitNotes}
              placeholder="Add notes..."
              className="w-full resize-none rounded-md border border-transparent bg-transparent text-[12.5px] leading-relaxed text-muted-ink outline-none placeholder:text-muted-soft focus:border-hairline focus:bg-floor-hover focus:p-2"
            />
          ) : task.notes ? (
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-muted-ink">
              {task.notes}
            </p>
          ) : (
            <p className="text-[12px] text-muted-soft">
              Managed in {sourceName(task.source)}.
            </p>
          )}
        </div>

        {/* Properties */}
        <div className="space-y-2.5 rounded-lg border border-hairline bg-surface/40 p-3 text-[12px]">
          {/* Status */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-ink">Status</span>
            {caps.statusOptions && caps.statusOptions.length > 0 ? (
              <select
                value={task.remoteStatus?.id ?? caps.statusOptions[0]?.id}
                disabled={busy}
                onChange={e =>
                  void runAction(() =>
                    onUpdate({id: task.id, statusId: e.target.value}),
                  )
                }
                className="rounded-md border border-hairline bg-surface-card px-2 py-1 text-[12px] text-ink outline-none focus:border-cta"
              >
                {caps.statusOptions.map(opt => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            ) : (
              <Button
                size="xs"
                variant={task.completed ? 'secondary' : 'outline'}
                disabled={busy}
                onClick={() =>
                  void runAction(() =>
                    onUpdate({id: task.id, completed: !task.completed}),
                  )
                }
              >
                {task.completed ? 'Completed' : 'Mark done'}
              </Button>
            )}
          </div>

          {/* When */}
          <div className="flex items-center justify-between gap-3">
            <span className="flex items-center gap-1.5 text-muted-ink">
              When
              {!caps.syncsWhen && (
                <span className="text-[10px] text-muted-soft">(Loop only)</span>
              )}
            </span>
            <div className="flex items-center gap-1">
              {(
                [
                  {id: 'today', label: 'Today'},
                  {id: 'tomorrow', label: 'Tomorrow'},
                  {id: null, label: 'None'},
                ] as const
              ).map(opt => {
                const active = task.plannedFor === opt.id;

                return (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction(() =>
                        onUpdate({id: task.id, plannedFor: opt.id}),
                      )
                    }
                    className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                      active
                        ? 'bg-selected font-medium text-on-selected'
                        : 'text-muted-ink hover:bg-floor-hover hover:text-ink'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Separate read-only remote due badge on trackers */}
          {!caps.syncsWhen && task.remoteDue && (
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted-ink">
                {sourceName(task.source)} due
              </span>
              <span className="text-[11px] tabular-nums text-ink">
                {task.remoteDue}
              </span>
            </div>
          )}

          {/* Workspace (Rule 4: editable before thread, locked once thread exists) */}
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-ink">Workspace</span>
            {!task.thread ? (
              <select
                value={task.projectId ?? ''}
                disabled={busy}
                onChange={e =>
                  void runAction(() =>
                    onUpdate({
                      id: task.id,
                      projectId: e.target.value || null,
                    }),
                  )
                }
                className="max-w-[180px] truncate rounded-md border border-hairline bg-surface-card px-2 py-1 text-[12px] text-ink outline-none focus:border-cta"
              >
                <option value="">Default workspace</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            ) : (
              <div className="relative flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => onOpenThread(task.thread!.id)}
                  className="flex items-center gap-1.5 rounded-md border border-hairline bg-surface-card px-2 py-1 text-[12px] text-ink transition-colors hover:border-hairline-strong"
                  title="Open linked thread"
                >
                  <ProjectGlyph icon={activeProject?.icon} size={13} />
                  <span className="max-w-[120px] truncate">
                    {activeProject?.name ?? 'Workspace'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setWorkspaceMenuOpen(o => !o)}
                  aria-label="Thread workspace options"
                  className="rounded border border-hairline bg-surface-card px-1.5 py-1 text-[11px] text-muted-ink hover:text-ink"
                >
                  ···
                </button>

                {workspaceMenuOpen && (
                  <div className="absolute right-0 top-full z-20 mt-1 w-60 rounded-lg border border-hairline bg-surface-card p-1.5 shadow-lg">
                    {otherProjects.length > 0 && (
                      <>
                        <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-soft">
                          Move thread
                        </div>
                        {canMoveThread ? (
                          otherProjects.map(p => (
                            <button
                              key={`move-${p.id}`}
                              type="button"
                              onClick={() => {
                                setWorkspaceMenuOpen(false);
                                void runAction(() =>
                                  onMoveThread(task.id, p.id),
                                );
                              }}
                              className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-ink hover:bg-floor-hover"
                            >
                              <ProjectGlyph icon={p.icon} size={13} />
                              <span className="truncate">{p.name}</span>
                            </button>
                          ))
                        ) : (
                          <div className="px-2 py-1 text-[11px] text-muted-soft">
                            {task.thread.hasWorktree
                              ? 'Locked to a git worktree.'
                              : 'Wait for the thread to finish.'}
                          </div>
                        )}

                        <div className="my-1 border-t border-hairline" />
                        <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wide text-muted-soft">
                          Start new thread in
                        </div>
                        {otherProjects.map(p => (
                          <button
                            key={`new-${p.id}`}
                            type="button"
                            onClick={() => {
                              setWorkspaceMenuOpen(false);
                              void runAction(() =>
                                onRunInLoop(task.id, p.id, true),
                              );
                            }}
                            className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-[12px] text-ink hover:bg-floor-hover"
                          >
                            <ProjectGlyph icon={p.icon} size={13} />
                            <span className="truncate">{p.name}</span>
                          </button>
                        ))}
                        <div className="my-1 border-t border-hairline" />
                      </>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setWorkspaceMenuOpen(false);
                        void runAction(() => onUnlinkThread(task.id));
                      }}
                      className="flex w-full items-center rounded px-2 py-1.5 text-left text-[12px] text-rose-400 hover:bg-floor-hover"
                    >
                      Unlink thread
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Checklist (Rule 5: collapsed when empty) */}
        <div>
          {!showChecklist ? (
            <button
              type="button"
              onClick={() => setShowChecklist(true)}
              className="text-[12px] text-muted-soft transition-colors hover:text-ink"
            >
              + Add checklist
            </button>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium uppercase tracking-wide text-muted-soft">
                  Checklist
                  {caps.checklistMode === 'local-only' && ' (private)'}
                </span>
              </div>
              <div className="space-y-1">
                {task.checklist.map(step => (
                  <div
                    key={step.id}
                    className="group flex items-center gap-2 rounded px-1 py-1 hover:bg-floor-hover"
                  >
                    <input
                      type="checkbox"
                      checked={step.done}
                      onChange={() =>
                        saveChecklist(
                          task.checklist.map(s =>
                            s.id === step.id ? {...s, done: !s.done} : s,
                          ),
                        )
                      }
                      className="h-3.5 w-3.5 rounded border-hairline accent-cta"
                    />
                    <span
                      className={`flex-1 text-[12.5px] ${
                        step.done ? 'text-muted-soft line-through' : 'text-ink'
                      }`}
                    >
                      {step.text}
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        saveChecklist(
                          task.checklist.filter(s => s.id !== step.id),
                        )
                      }
                      className="text-[11px] text-muted-soft opacity-0 hover:text-rose-400 group-hover:opacity-100"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={newStepText}
                  onChange={e => setNewStepText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addStep();
                    }
                  }}
                  placeholder="Add a step..."
                  className="flex-1 rounded-md border border-hairline bg-surface px-2 py-1 text-[12px] text-ink outline-none placeholder:text-muted-soft focus:border-cta"
                />
                <Button size="xs" variant="ghost" onClick={addStep}>
                  Add
                </Button>
              </div>
            </div>
          )}
        </div>

        {/* Loop Thread Section */}
        <div className="space-y-2.5 rounded-lg border border-hairline bg-surface/50 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-medium uppercase tracking-wide text-muted-soft">
              Loop thread
            </span>
            {task.thread && (
              <span
                className={`flex items-center gap-1.5 text-[11px] font-medium ${threadBadge(task.thread.state).tone}`}
              >
                {task.thread.state === 'running' ? (
                  <SpinnerIcon size={11} />
                ) : (
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${threadBadge(task.thread.state).dot}`}
                  />
                )}
                {threadBadge(task.thread.state).label}
              </span>
            )}
          </div>

          {!task.thread ? (
            <div className="space-y-2">
              <p className="text-[12px] text-muted-ink">
                Hand this task to Loop to investigate, draft changes, or prepare
                a summary in a private thread.
              </p>
              <Button
                size="sm"
                disabled={busy}
                onClick={() => void runAction(() => onRunInLoop(task.id))}
                className="w-full"
              >
                Run in Loop
              </Button>
            </div>
          ) : (
            <div className="space-y-2.5">
              {task.thread.summary && (
                <p className="line-clamp-4 text-[12px] leading-relaxed text-ink">
                  {task.thread.summary}
                </p>
              )}

              <div className="flex items-center gap-2">
                <Button
                  size="xs"
                  onClick={() => onOpenThread(task.thread!.id)}
                  className="flex-1"
                >
                  Open thread
                </Button>

                {caps.commentPolicy !== 'none' && (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={openDraftComment}
                  >
                    Draft comment
                  </Button>
                )}
              </div>

              {/* Private inline reply */}
              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  value={replyText}
                  onChange={e => setReplyText(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendReply();
                    }
                  }}
                  placeholder="Reply privately to Loop..."
                  className="flex-1 rounded-md border border-hairline bg-surface-card px-2.5 py-1.5 text-[12px] text-ink outline-none placeholder:text-muted-soft focus:border-cta"
                />
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={!replyText.trim() || busy}
                  onClick={handleSendReply}
                >
                  Send
                </Button>
              </div>
            </div>
          )}

          {/* Explicit Draft Comment Preview (Rule 6: never 1-click publish) */}
          {draftCommentOpen && (
            <div className="space-y-2 border-t border-hairline pt-2.5">
              <div className="text-[11px] font-medium text-ink">
                Draft comment for {task.key ?? sourceName(task.source)}
              </div>
              <textarea
                rows={4}
                value={draftCommentBody}
                onChange={e => setDraftCommentBody(e.target.value)}
                className="w-full resize-none rounded-md border border-hairline bg-surface-card p-2 text-[12px] text-ink outline-none focus:border-cta"
              />
              <div className="flex items-center justify-end gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => setDraftCommentOpen(false)}
                >
                  Cancel
                </Button>
                <Button
                  size="xs"
                  disabled={!draftCommentBody.trim() || busy}
                  onClick={handlePostComment}
                >
                  Post to {sourceName(task.source)}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Footer danger action (Rule 7) */}
      <div className="flex items-center justify-between border-t border-hairline px-4 py-2.5">
        {caps.canDelete ? (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction(async () => {
                await onDelete(task.id);
                onClose();
              })
            }
            className="text-[12px] text-muted-soft transition-colors hover:text-rose-400"
          >
            Delete task
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              void runAction(async () => {
                await onUpdate({id: task.id, dismissed: !task.dismissed});
                onClose();
              })
            }
            className="text-[12px] text-muted-soft transition-colors hover:text-ink"
          >
            {task.dismissed ? 'Restore to Loop' : 'Dismiss from Loop'}
          </button>
        )}
      </div>
    </aside>
  );
}
