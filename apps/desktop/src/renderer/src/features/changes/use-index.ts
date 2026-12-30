import type {Checkout} from '@n8n-werk/protocol/host-api/inputs';
import type {
  StagedChange,
  UnstagedChange,
} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useRef, useState} from 'react';

import {host} from '@/lib/host';
import {LruMap} from '@/lib/lru-map';

import type {FileChange} from './file-changes';
import type {GitActions} from './use-git-state';

interface IndexSnapshot {
  staged: StagedChange[];
  working: UnstagedChange[];
}

/** Last loaded index per checkout so switching threads doesn't blank staged/working lists. */
const indexCache = new LruMap<string, IndexSnapshot>(20);

function fallbackKey(at: Checkout | null): string | null {
  if (!at) return null;

  return typeof at === 'string' ? at : `${at.workspaceId}:${at.worktreeId}`;
}

/**
 * What's staged in git's index and what isn't yet, across the checkout, loaded again when the thread's files change,
 * after any stage, unstage, commit or discard, when the checkout changes outside the app, and when the window regains focus.
 */
export function useIndex(
  at: Checkout | null,
  changes: FileChange[],
  git: GitActions,
  cloud: boolean,
  /** Stable checkout key (e.g. project + worktree + placement) shared across threads in the same checkout. */
  checkoutKey?: string | null,
  /** When false (e.g. the panel is hidden), skip polling until visible again. */
  active = true,
): IndexSnapshot {
  const key = at && !cloud ? (checkoutKey ?? fallbackKey(at)) : null;

  const [entry, setEntry] = useState<{
    key: string | null;
    data: IndexSnapshot;
  }>(() => ({key, data: (key && indexCache.get(key)) || NONE}));

  const shownKey = useRef<string | null>(null);
  const paths = changes.map(c => c.path).join('\n');
  const edits = changes.reduce((n, c) => n + c.hunks.length, 0);

  useEffect(() => {
    if (!at || cloud || !key || !active) return;
    let live = true;

    const load = () => {
      const named = paths ? paths.split('\n') : [];

      Promise.all([
        host.getStagedChanges(at, named),
        host.getUnstagedChanges(at, named),
      ]).then(
        ([staged, working]) => {
          const data = {staged, working};
          indexCache.set(key, data);
          if (live) setEntry({key, data});
        },
        () => {
          if (live) setEntry({key, data: NONE});
        },
      );
    };

    // Switching checkouts refreshes right away; edits during a turn wait for a pause.
    const switched = shownKey.current !== key;
    shownKey.current = key;
    const timer = setTimeout(load, switched ? 0 : 200);
    // The user may stage in a terminal; pick that up when they come back.
    window.addEventListener('focus', load);

    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('focus', load);
    };
    // `edits` only triggers a refresh.
  }, [at, cloud, key, paths, edits, git.version, git.indexVersion, active]);

  if (!key) return NONE;

  return entry.key === key ? entry.data : (indexCache.get(key) ?? NONE);
}

const NONE: IndexSnapshot = {staged: [], working: []};
