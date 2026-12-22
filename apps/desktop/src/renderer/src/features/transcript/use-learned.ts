import type {MemoryLearned} from '@n8n-werk/protocol';
import {useCallback, useEffect, useState} from 'react';

import {host} from '@/lib/host';

/** What the thread taught long-term memory so far, kept current as memory changes; empty without a thread. */
const EMPTY_LEARNED: MemoryLearned[] = [];

export function useLearned(threadId: string | null): MemoryLearned[] {
  const [state, setState] = useState<{
    threadId: string | null;
    items: MemoryLearned[];
  }>({threadId: null, items: EMPTY_LEARNED});

  const load = useCallback(() => {
    if (!threadId) return () => {};

    let live = true;
    host
      .memoryLearned(threadId)
      .then(next => live && setState({threadId, items: next}))
      .catch(() => live && setState({threadId, items: EMPTY_LEARNED}));

    return () => {
      live = false;
    };
  }, [threadId]);

  useEffect(() => {
    if (!threadId) return undefined;
    let cancel = load();
    const off = host.onMemoryChanged(() => {
      cancel();
      cancel = load();
    });

    return () => {
      cancel();
      off();
    };
  }, [threadId, load]);

  return threadId && state.threadId === threadId ? state.items : EMPTY_LEARNED;
}
