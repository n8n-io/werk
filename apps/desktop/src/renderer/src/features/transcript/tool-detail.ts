import type {ToolCallDetail} from '@n8n-werk/protocol/host-api/types';
import {createContext, useContext, useEffect, useState} from 'react';

import {host} from '../../lib/host';
import type {Item} from './transcript-reducer';

export const ThreadIdContext = createContext<string | undefined>(undefined);

type ToolItem = Extract<Item, {kind: 'tool'}>;

const MAX_DETAIL_CACHE = 128;
const detailCache = new Map<string, ToolCallDetail>();

function getCached(key: string): ToolCallDetail | undefined {
  const hit = detailCache.get(key);
  if (!hit) return undefined;
  detailCache.delete(key);
  detailCache.set(key, hit);

  return hit;
}

function setCached(key: string, value: ToolCallDetail): void {
  detailCache.delete(key);
  detailCache.set(key, value);

  while (detailCache.size > MAX_DETAIL_CACHE) {
    const oldest = detailCache.keys().next().value;
    if (oldest === undefined) break;
    detailCache.delete(oldest);
  }
}

function mergeDetail(item: ToolItem, detail: ToolCallDetail): ToolItem {
  return {
    ...item,
    ...(detail.input !== undefined ? {input: detail.input} : {}),
    ...(detail.output !== undefined ? {output: detail.output} : {}),
    ...(detail.scriptSteps !== undefined
      ? {scriptSteps: detail.scriptSteps}
      : {}),
    detailsOmitted: undefined,
  };
}

/**
 * Lazily hydrates a collapsed tool row's omitted `input` / `output` / `scriptSteps` on first expand.
 * Returns the original `item` with zero overhead when `detailsOmitted` is false or the row is closed.
 */
function useCachedToolDetail(
  threadId: string | undefined,
  callId: string,
  detailSeqs: readonly number[] | undefined,
  enabled: boolean,
): {
  detail: ToolCallDetail | undefined;
  loading: boolean;
  error: string | null;
  retry: () => void;
} {
  const seqKey = detailSeqs?.join(',') ?? '';
  const needsFetch = Boolean(enabled && detailSeqs?.length && threadId);
  // Include seqKey so expanding a running call ([startSeq]) never hides the later finished output ([startSeq, finishSeq]).
  const cacheKey = threadId && seqKey ? `${threadId}:${callId}:${seqKey}` : '';
  const cached = needsFetch && cacheKey ? getCached(cacheKey) : undefined;
  const [loaded, setLoaded] = useState<
    {key: string; detail: ToolCallDetail} | undefined
  >(cached && cacheKey ? {key: cacheKey, detail: cached} : undefined);

  const [loading, setLoading] = useState(needsFetch && !cached);
  const [error, setError] = useState<{key: string; message: string} | null>(
    null,
  );

  const [attempt, setAttempt] = useState(0);

  const activeDetail =
    loaded && loaded.key === cacheKey ? loaded.detail : cached;

  const activeError = error && error.key === cacheKey ? error.message : null;

  useEffect(() => {
    if (!needsFetch || !threadId || !detailSeqs?.length || !cacheKey) {
      setLoading(false);

      return;
    }

    const hit = getCached(cacheKey);

    if (hit) {
      setLoaded({key: cacheKey, detail: hit});
      setLoading(false);
      setError(null);

      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    host
      .getToolCallDetail(threadId, [...detailSeqs])
      .then(res => {
        if (cancelled) return;

        if (res) {
          setCached(cacheKey, res);
          setLoaded({key: cacheKey, detail: res});
        } else {
          setError({key: cacheKey, message: 'Tool details are unavailable.'});
        }

        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        setError({
          key: cacheKey,
          message:
            err instanceof Error ? err.message : 'Failed to load tool details.',
        });

        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // seqKey tracks detailSeqs content without re-fetching on new array references.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsFetch, threadId, cacheKey, seqKey, attempt]);

  return {
    detail: activeDetail,
    loading: needsFetch && !activeDetail && loading,
    error: needsFetch && !activeDetail ? activeError : null,
    retry: () => setAttempt(n => n + 1),
  };
}

/**
 * Lazily hydrates a collapsed tool row's omitted `input` / `output` / `scriptSteps` on first expand.
 * Returns the original `item` with zero overhead when `detailsOmitted` is false or the row is closed.
 */
export function useToolDetail(
  item: ToolItem,
  expanded: boolean,
): {
  item: ToolItem;
  loading: boolean;
  error: string | null;
  retry: () => void;
} {
  const threadId = useContext(ThreadIdContext);
  const {detail, loading, error, retry} = useCachedToolDetail(
    threadId,
    item.id,
    item.detailSeqs,
    Boolean(expanded && item.detailsOmitted),
  );

  return {
    item: detail ? mergeDetail(item, detail) : item,
    loading,
    error,
    retry,
  };
}

/** Shares the same bounded LRU cache and lazy fetch for command tabs opened from a projected tool row. */
export function useCommandDetail(
  threadId: string | undefined,
  callId: string,
  detailSeqs: readonly number[] | undefined,
  enabled: boolean,
): ToolCallDetail | undefined {
  return useCachedToolDetail(threadId, callId, detailSeqs, enabled).detail;
}
