import type {Checkout, Place} from '@n8n-werk/protocol/host-api/inputs';
import type {
  BranchLog,
  BranchPr,
  WorktreeStatus,
} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useRef, useState} from 'react';

import {host} from '@/lib/host';
import {LruMap} from '@/lib/lru-map';

import type {FileChange} from './file-changes';
import type {GitActions} from './use-git-state';

/** Last loaded branch log per checkout+base so switching threads doesn't collapse or flash stale branch headers. */
const branchLogCache = new LruMap<string, BranchLog | null>(20);

/**
 * The thread's branch and latest commits, loaded again after a commit, a push or a discard, when asked, and, for its
 * line count, when the thread's files change or the window regains focus.
 */
export function useBranchLog(
  at: Checkout | null,
  git: GitActions,
  base: string | null,
  changes: FileChange[],
  checkoutKey: string | null,
  active = true,
) {
  const cacheKey = at && checkoutKey ? `${checkoutKey}\n${base ?? ''}` : null;
  const [entry, setEntry] = useState<{
    key: string | null;
    log: BranchLog | null;
  }>(() => ({
    key: cacheKey,
    log: (cacheKey && branchLogCache.get(cacheKey)) || null,
  }));

  const [reloads, setReloads] = useState(0);
  const shownKey = useRef<string | null>(null);
  // Commits made outside the panel, by the agent or in a terminal, change the unpushed count.
  const unpushed = git.state?.unpushed;
  const edits = changes.reduce((n, c) => n + c.hunks.length, 0);

  useEffect(() => {
    if (!at || !cacheKey || !active) return;
    let live = true;

    const load = () =>
      host.getBranchLog(at, base ?? undefined).then(
        l => {
          branchLogCache.set(cacheKey, l);
          if (live) setEntry({key: cacheKey, log: l});
        },
        () => {
          if (live) setEntry({key: cacheKey, log: null});
        },
      );

    // Switching checkouts or base refreshes right away; edits during a turn wait for a pause.
    const switched = shownKey.current !== cacheKey;
    shownKey.current = cacheKey;
    const timer = setTimeout(load, switched ? 0 : 200);
    window.addEventListener('focus', load);

    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener('focus', load);
    };
    // `edits` only triggers a refresh.
  }, [
    at,
    cacheKey,
    git.version,
    git.indexVersion,
    unpushed,
    reloads,
    base,
    edits,
    active,
  ]);

  const log = !cacheKey
    ? null
    : entry.key === cacheKey
      ? entry.log
      : (branchLogCache.get(cacheKey) ?? null);

  return at && log ? {...log, reload: () => setReloads(n => n + 1)} : null;
}

/** The project's git status (dirty count, ahead/behind, defaultBranch), refreshed alongside the panel's git state. */
export function usePlaceStatus(
  place: Place | undefined,
  git: GitActions,
  active = true,
) {
  const [status, setStatus] = useState<WorktreeStatus | null>(null);
  const [reloads, setReloads] = useState(0);
  const projectId = place?.projectId;
  const pl = place?.placement;

  useEffect(() => {
    if (!projectId || !active) return;
    let live = true;
    host.getWorktreeStatus(projectId, pl).then(
      s => live && setStatus(s),
      () => undefined,
    );

    return () => {
      live = false;
    };
  }, [projectId, pl, git.version, git.indexVersion, reloads, active]);

  return {
    status,
    reload: () => setReloads(n => n + 1),
  };
}

/** Last loaded PR per checkout+branch so switching threads doesn't hide and re-show the PR glance strip. */
const branchPrCache = new LruMap<string, BranchPr | null>(30);

/** The branch's pull request, asked for again when the branch changes or after a commit or push. */
export function useBranchPr(
  threadId: string | null,
  branch: string | null,
  version: number,
  checkoutKey: string | null,
  active = true,
) {
  const cacheKey = branch && checkoutKey ? `${checkoutKey}\n${branch}` : null;
  const [entry, setEntry] = useState<{
    key: string | null;
    pr: BranchPr | null;
  }>(() => ({
    key: cacheKey,
    pr: (cacheKey && branchPrCache.get(cacheKey)) || null,
  }));

  useEffect(() => {
    if (!threadId || !branch || !cacheKey || !active) return;
    let live = true;
    host.getBranchPr(threadId).then(
      p => {
        branchPrCache.set(cacheKey, p);
        if (live) setEntry({key: cacheKey, pr: p});
      },
      () => {
        if (live) setEntry({key: cacheKey, pr: null});
      },
    );

    return () => {
      live = false;
    };
  }, [threadId, branch, version, cacheKey, active]);

  // A pull request from the branch before a switch isn't this one's.
  if (!cacheKey) return null;

  return entry.key === cacheKey
    ? entry.pr
    : (branchPrCache.get(cacheKey) ?? null);
}
