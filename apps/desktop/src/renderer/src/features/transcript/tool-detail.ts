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
  const needsFetch = Boolean(
    expanded && item.detailsOmitted && item.detailSeqs?.length && threadId,
  );

  const cacheKey = threadId ? `${threadId}:${item.id}` : '';
  const initial = needsFetch && cacheKey ? getCached(cacheKey) : undefined;
  const [detail, setDetail] = useState<ToolCallDetail | undefined>(initial);
  const [loading, setLoading] = useState(needsFetch && !initial);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  const seqKey = item.detailSeqs?.join(',') ?? '';

  useEffect(() => {
    if (!needsFetch || !threadId || !item.detailSeqs?.length) {
      setLoading(false);

      return;
    }

    const hit = getCached(cacheKey);

    if (hit) {
      setDetail(hit);
      setLoading(false);
      setError(null);

      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    host
      .getToolCallDetail(threadId, item.detailSeqs)
      .then(res => {
        if (cancelled) return;

        if (res) {
          setCached(cacheKey, res);
          setDetail(res);
        }

        setLoading(false);
      })
      .catch(err => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : 'Failed to load tool details.',
        );

        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
    // seqKey tracks item.detailSeqs content without re-fetching on new array references.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsFetch, threadId, cacheKey, seqKey, attempt]);

  const resolved = detail ? mergeDetail(item, detail) : item;

  return {
    item: resolved,
    loading: needsFetch && !detail && loading,
    error: needsFetch && !detail ? error : null,
    retry: () => setAttempt(n => n + 1),
  };
}
