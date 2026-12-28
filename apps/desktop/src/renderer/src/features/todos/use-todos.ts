import type {
  TodoCreateInput,
  TodoItem,
  TodoPostCommentResult,
  TodoSourceId,
  TodoSourceStatus,
  TodoSourceUpdateInput,
  TodosSnapshot,
  TodoUpdateInput,
} from '@n8n-werk/protocol/host-api/todos';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {host} from '@/lib/host';

import {
  matchesDateView,
  taskNeedsAttention,
  type TodoDateView,
} from './date-filters';

export type TodosView = TodoDateView | 'all' | `source:${TodoSourceId}`;

export interface TodosState {
  snapshot: TodosSnapshot | null;
  loading: boolean;
  error: string | null;
  view: TodosView;
  setView: (view: TodosView) => void;
  selectedId: string | null;
  inspectorOpen: boolean;
  setInspectorOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
  selectTask: (id: string | null, open?: boolean) => void;
  sourcesOpen: boolean;
  setSourcesOpen: (open: boolean) => void;
  needsCount: number;
  todayCount: number;
  allCount: number;
  refresh: () => Promise<void>;
  sync: (source?: TodoSourceId) => Promise<void>;
  create: (input: TodoCreateInput) => Promise<TodoItem>;
  update: (input: TodoUpdateInput) => Promise<TodoItem>;
  remove: (id: string) => Promise<void>;
  runInLoop: (
    id: string,
    workspaceId?: string,
    forceNew?: boolean,
  ) => Promise<TodoItem>;
  reply: (id: string, text: string) => Promise<TodoItem>;
  moveThread: (id: string, targetProjectId: string) => Promise<TodoItem>;
  unlinkThread: (id: string) => Promise<TodoItem>;
  postComment: (id: string, body: string) => Promise<TodoPostCommentResult>;
  updateSource: (input: TodoSourceUpdateInput) => Promise<TodoSourceStatus>;
}

export function useTodos(enabled: boolean): TodosState {
  const [snapshot, setSnapshot] = useState<TodosSnapshot | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [view, setView] = useState<TodosView>('today');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const selectTask = useCallback((id: string | null, open = Boolean(id)) => {
    setSelectedId(id);
    setInspectorOpen(open);
  }, []);

  // Every fetch takes a ticket; only the latest one may land. A mutation's own refresh and the host's
  // todosChanged push often race, and an older snapshot landing last flashes the previous state back.
  const ticketRef = useRef(0);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    const ticket = ++ticketRef.current;

    try {
      const next = await host.todosSnapshot();
      if (ticket !== ticketRef.current) return;
      setSnapshot(next);
      setError(null);
    } catch (err) {
      if (ticket !== ticketRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (ticket === ticketRef.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const tickets = ticketRef;

    const load = () => {
      const ticket = ++tickets.current;
      const latest = () => live && ticket === tickets.current;

      void host
        .todosSnapshot()
        .then(next => {
          if (!latest()) return;
          setSnapshot(next);
          setError(null);
        })
        .catch(err => {
          if (!latest()) return;
          setError(err instanceof Error ? err.message : String(err));
        })
        .finally(() => {
          if (latest()) setLoading(false);
        });
    };

    load();
    const unsub = host.onTodosChanged(load);

    return () => {
      live = false;
      unsub();
    };
  }, [enabled]);

  const sync = useCallback(async (source?: TodoSourceId) => {
    const ticket = ++ticketRef.current;

    try {
      const next = await host.todosSync(source);
      if (ticket !== ticketRef.current) return;
      setSnapshot(next);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }, []);

  /** Shows a change right away instead of after the host round trip; the next snapshot confirms or reverts it. */
  const patchTasks = useCallback(
    (fn: (tasks: TodoItem[]) => TodoItem[]) =>
      setSnapshot(s => (s ? {...s, tasks: fn(s.tasks)} : s)),
    [],
  );

  const create = useCallback(
    async (input: TodoCreateInput) => {
      const item = await host.todosCreate(input);
      patchTasks(tasks =>
        tasks.some(t => t.id === item.id) ? tasks : [item, ...tasks],
      );

      void refresh();

      return item;
    },
    [patchTasks, refresh],
  );

  const update = useCallback(
    async (input: TodoUpdateInput) => {
      patchTasks(tasks =>
        tasks.map(t => (t.id === input.id ? applyUpdate(t, input) : t)),
      );

      try {
        return await host.todosUpdate(input);
      } finally {
        void refresh();
      }
    },
    [patchTasks, refresh],
  );

  const remove = useCallback(
    async (id: string) => {
      patchTasks(tasks => tasks.filter(t => t.id !== id));

      try {
        await host.todosDelete(id);
      } finally {
        void refresh();
      }
    },
    [patchTasks, refresh],
  );

  const runInLoop = useCallback(
    async (id: string, workspaceId?: string, forceNew?: boolean) => {
      const item = await host.todosRunInLoop(id, workspaceId, forceNew);
      void refresh();

      return item;
    },
    [refresh],
  );

  const reply = useCallback(
    async (id: string, text: string) => {
      const item = await host.todosReply(id, text);
      void refresh();

      return item;
    },
    [refresh],
  );

  const moveThread = useCallback(
    async (id: string, targetProjectId: string) => {
      const item = await host.todosMoveThread(id, targetProjectId);
      void refresh();

      return item;
    },
    [refresh],
  );

  const unlinkThread = useCallback(
    async (id: string) => {
      const item = await host.todosUnlinkThread(id);
      void refresh();

      return item;
    },
    [refresh],
  );

  const postComment = useCallback(async (id: string, body: string) => {
    return host.todosPostComment(id, body);
  }, []);

  const updateSource = useCallback(
    async (input: TodoSourceUpdateInput) => {
      const status = await host.todosUpdateSource(input);
      void refresh();

      return status;
    },
    [refresh],
  );

  // Derive effective selection so removed tasks don't stay selected.
  const selectedExists =
    selectedId !== null &&
    (!snapshot || snapshot.tasks.some(t => t.id === selectedId));

  const effectiveSelectedId = selectedExists ? selectedId : null;
  const effectiveInspectorOpen = selectedExists && inspectorOpen;

  const {needsCount, todayCount, allCount} = useMemo(() => {
    const tasks = snapshot?.tasks ?? [];
    const open = tasks.filter(t => !t.completed && !t.dismissed);
    const needs = open.filter(taskNeedsAttention).length;
    const today = open.filter(t => matchesDateView(t, 'today')).length;

    return {needsCount: needs, todayCount: today, allCount: open.length};
  }, [snapshot]);

  return {
    snapshot,
    loading,
    error,
    view,
    setView,
    selectedId: effectiveSelectedId,
    inspectorOpen: effectiveInspectorOpen,
    setInspectorOpen,
    selectTask,
    sourcesOpen,
    setSourcesOpen,
    needsCount,
    todayCount,
    allCount,
    refresh,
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
  };
}

/** The fields of an update the renderer can show before the host confirms it. */
function applyUpdate(task: TodoItem, input: TodoUpdateInput): TodoItem {
  const next: TodoItem = {...task};
  if (input.title !== undefined) next.title = input.title;
  if (input.notes !== undefined) next.notes = input.notes;
  if (input.plannedFor !== undefined) next.plannedFor = input.plannedFor;
  if (input.completed !== undefined) next.completed = input.completed;
  if (input.dismissed !== undefined) next.dismissed = input.dismissed;
  if (input.checklist !== undefined) next.checklist = input.checklist;

  if (input.statusId !== undefined) {
    const status = task.capabilities.statusOptions?.find(
      o => o.id === input.statusId,
    );

    if (status) next.remoteStatus = status;
  }

  if (input.workspaceId !== undefined && !task.thread) {
    next.workspaceId = input.workspaceId;
  }

  return next;
}
