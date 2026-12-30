import type {Placement, Worktree} from '@n8n-werk/protocol/host-api/types';
import {useCallback, useSyncExternalStore} from 'react';

import {cachedWorktreePrs} from '@/features/sidebar/use-worktree-status';
import {host} from '@/lib/host';

import {projectPrBatches, type WorktreePrs} from './project-pr-rows';

interface Snapshot {
  prs: WorktreePrs;
  loading: boolean;
  incomplete?: boolean;
}

// Overview and the panel can mount independently. One poller per set of member
// worktrees, including those with no threads, lives until the last view leaves.
const active = new Map<string, ReturnType<typeof start>>();

function start(workspaceId: string, batches: [Placement, string[]][]) {
  const listeners = new Set<() => void>();
  const prs: WorktreePrs = {};

  for (const [placement, ids] of batches) {
    const cached = cachedWorktreePrs(workspaceId, placement);
    for (const id of ids) if (cached[id] !== undefined) prs[id] = cached[id];
  }

  let snapshot: Snapshot = {prs, loading: batches.length > 0};
  let refreshing = false;

  async function refresh() {
    if (refreshing) return;
    refreshing = true;
    let incomplete = false;
    await Promise.all(
      batches.map(async ([placement, ids]) => {
        const next = await host
          .getWorktreePrs(workspaceId, placement, ids)
          .catch(() => null);

        // Omitted keys are failed lookups; explicit null clears a cached PR.
        if (!next || ids.some(id => !(id in next))) incomplete = true;

        if (next && listeners.size) {
          snapshot = {...snapshot, prs: {...snapshot.prs, ...next}};
          for (const notify of listeners) notify();
        }
      }),
    );

    refreshing = false;
    snapshot = {...snapshot, loading: false, incomplete};
    for (const notify of listeners) notify();
  }

  const initial = setTimeout(() => void refresh(), 0);
  window.addEventListener('focus', refresh);
  const interval = setInterval(() => {
    if (document.hasFocus()) void refresh();
  }, 65_000);

  return {
    listeners,
    read: () => snapshot,
    stop() {
      clearTimeout(initial);
      window.removeEventListener('focus', refresh);
      clearInterval(interval);
    },
  };
}

const initial: Snapshot = {prs: {}, loading: true};

export function useProjectPrData(
  workspaceId: string,
  trees: Worktree[],
): Snapshot {
  const signature = JSON.stringify(projectPrBatches(trees));
  const key = JSON.stringify([workspaceId, signature]);
  const subscribe = useCallback(
    (notify: () => void) => {
      const entry =
        active.get(key) ?? start(workspaceId, JSON.parse(signature));

      active.set(key, entry);
      entry.listeners.add(notify);

      return () => {
        entry.listeners.delete(notify);

        if (!entry.listeners.size) {
          entry.stop();
          active.delete(key);
        }
      };
    },
    [key, workspaceId, signature],
  );

  return useSyncExternalStore(
    subscribe,
    () => active.get(key)?.read() ?? initial,
  );
}
