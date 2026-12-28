import type {
  Placement,
  WorkspaceIssues,
  ThreadSummary,
  ThreadTaskLink,
} from '@n8n-werk/protocol/host-api/types';
import {
  createContext,
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from 'react';

import {host} from '@/lib/host';

import {linkedIssueIds} from './issue-link';

/** Slightly longer than the host's 60s issue cache, like the PR polls, so a poll doesn't land inside it. */
const POLL_MS = 65_000;
/** Aligned with the PR and git reads, so bursts of thread updates coalesce. */
const REFRESH_DELAY_MS = 400;
/** A second reader mounting right after the first doesn't ask again. */
const FRESH_MS = 5_000;

/**
 * One project's issues on one machine, shared by everyone showing them (the sidebar, the Issue tab), so they're asked
 * for once however many read them.
 */
interface Entry {
  data: WorkspaceIssues | null;
  listeners: Set<() => void>;
  readers: number;
  loading: Promise<void> | null;
  /** Asked for again while loading: the running read started before what changed, so it reads once more after. */
  again: boolean;
  /** Issues no live thread links to that a reader asked for, like an archived thread's; read with the rest. */
  extras: Set<string>;
  loadedAt: number;
  savedJson: string | null;
  stop: (() => void) | null;
}

const entries = new Map<string, Entry>();

const cacheKeyOf = (workspaceId: string, placement: Placement) =>
  placement === 'cloud'
    ? `rokura.projectIssues.cloud.${workspaceId}`
    : `rokura.projectIssues.${workspaceId}`;

/** Reads the last cached issue snapshot for a workspace/placement without subscribing or polling. */
export function cachedWorkspaceIssues(
  workspaceId: string,
  placement: Placement,
): WorkspaceIssues | null {
  const entry = entries.get(`${placement}:${workspaceId}`);
  if (entry) return entry.data;

  return cached(workspaceId, placement);
}

function cached(
  workspaceId: string,
  placement: Placement,
): WorkspaceIssues | null {
  try {
    const saved = localStorage.getItem(cacheKeyOf(workspaceId, placement));

    return saved ? (JSON.parse(saved) as WorkspaceIssues) : null;
  } catch {
    return null;
  }
}

function entryOf(workspaceId: string, placement: Placement): Entry {
  const key = `${placement}:${workspaceId}`;
  let entry = entries.get(key);

  if (!entry) {
    entry = {
      // Starts from the last answer, so after a reload the sidebar keeps its issue titles while Linear is asked again.
      data: cached(workspaceId, placement),
      listeners: new Set(),
      readers: 0,
      loading: null,
      again: false,
      extras: new Set(),
      loadedAt: 0,
      savedJson: null,
      stop: null,
    };

    entries.set(key, entry);
  }

  return entry;
}

function load(workspaceId: string, placement: Placement): Promise<void> {
  const entry = entryOf(workspaceId, placement);

  if (entry.loading) {
    entry.again = true;

    return entry.loading;
  }

  entry.loadedAt = Date.now();

  entry.loading = host
    .getWorkspaceIssues(workspaceId, placement, [...entry.extras])
    .then(next => {
      entry.data = next;

      try {
        // Keep the sidebar reload cache small: omit full markdown descriptions and skip writes when unchanged.
        const slim: WorkspaceIssues = {
          ...next,
          issues: Object.fromEntries(
            Object.entries(next.issues).map(([id, item]) => [
              id,
              {...item, description: undefined},
            ]),
          ),
          ...(next.linkedTasks
            ? {
                linkedTasks: Object.fromEntries(
                  Object.entries(next.linkedTasks).map(([k, item]) => [
                    k,
                    {
                      ...item,
                      notes: undefined,
                      ...(item.plain
                        ? {
                            plain: {
                              ...item.plain,
                              customerEmail: undefined,
                              latestMessage: undefined,
                            },
                          }
                        : {}),
                    },
                  ]),
                ),
              }
            : {}),
        };

        const serialized = JSON.stringify(slim);

        if (serialized !== entry.savedJson) {
          entry.savedJson = serialized;
          localStorage.setItem(cacheKeyOf(workspaceId, placement), serialized);
        }
      } catch {
        // A full or unavailable storage only costs the head start on the next reload.
      }

      for (const listener of entry.listeners) listener();
    })
    // Not connected, or the host failed: keep what was shown, and try again on the next poll.
    .catch(() => {})
    .finally(() => {
      entry.loading = null;

      if (entry.again) {
        entry.again = false;
        void load(workspaceId, placement);
      }
    });

  return entry.loading;
}

/** Polls while the window is focused, and reads again when it regains focus, as long as anyone reads the entry. */
function watch(workspaceId: string, placement: Placement): () => void {
  const entry = entryOf(workspaceId, placement);
  entry.readers += 1;

  if (entry.readers === 1) {
    const onFocus = () => void load(workspaceId, placement);
    window.addEventListener('focus', onFocus);
    const interval = setInterval(() => {
      if (document.hasFocus()) void load(workspaceId, placement);
    }, POLL_MS);

    entry.stop = () => {
      window.removeEventListener('focus', onFocus);
      clearInterval(interval);
    };
  }

  return () => {
    entry.readers -= 1;

    if (entry.readers === 0) {
      entry.stop?.();
      entry.stop = null;
    }
  };
}

/**
 * The Linear issues a project's threads on `placement` link to, and their teams' statuses: read every ~65s while the
 * window is focused, on focus, and when the issues `threads` link to change. Null until first read. Readers of the same
 * project and machine share one read. `extra` is an issue no live thread may link to, like an archived thread's, read
 * along with the rest from then on.
 */
export function useWorkspaceIssues(
  workspaceId: string | null,
  placement: Placement,
  threads: readonly ThreadSummary[],
  enabled = true,
  extra: string | null = null,
): WorkspaceIssues | null {
  /** The project read, or null while off. */
  const pid = enabled ? workspaceId : null;
  const linked = pid
    ? linkedIssueIds(
        threads.filter(t => t.workspaceId === pid && t.placement === placement),
      )
    : '';

  const subscribe = useCallback(
    (listener: () => void) => {
      if (!pid) return () => {};

      const {listeners} = entryOf(pid, placement);
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    [pid, placement],
  );

  const data = useSyncExternalStore(subscribe, () =>
    pid ? entryOf(pid, placement).data : null,
  );

  useEffect(() => {
    if (!pid) return;

    return watch(pid, placement);
  }, [pid, placement]);

  useEffect(() => {
    if (!pid || !extra) return;
    const entry = entryOf(pid, placement);
    if (entry.extras.has(extra)) return;
    entry.extras.add(extra);
    void load(pid, placement);
  }, [pid, placement, extra]);

  // Read on mount (unless another reader just did) and whenever the linked issues change.
  const lastLinked = useRef<string | null>(null);
  useEffect(() => {
    if (!pid) return;
    const changed =
      lastLinked.current !== null && lastLinked.current !== linked;

    lastLinked.current = linked;
    if (!changed && Date.now() - entryOf(pid, placement).loadedAt < FRESH_MS)
      return;
    const timer = setTimeout(() => void load(pid, placement), REFRESH_DELAY_MS);

    return () => clearTimeout(timer);
  }, [pid, placement, linked]);

  return data;
}

/** What a project's sidebar tree knows of its issues: each machine's, and the issue/tasks each worktree shows. */
export interface SidebarIssues {
  local: WorkspaceIssues | null;
  cloud: WorkspaceIssues | null;
  /** By worktree id: the issue of its oldest linked thread. */
  worktrees: Record<string, string | null>;
  /** By worktree id: deduped non-Linear linked tasks (Plain, GitHub, Notion, etc.) shown inline beside Linear. */
  worktreeTasks: Record<string, ThreadTaskLink[]>;
}

/** Given by a project's sidebar tree to its rows; null outside it, where rows show no issue. */
export const WorkspaceIssuesContext = createContext<SidebarIssues | null>(null);
