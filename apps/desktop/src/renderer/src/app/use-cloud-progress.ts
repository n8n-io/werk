import type {
  CloudProgressEvent,
  CloudProgressStage,
} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useState} from 'react';

import {host} from '@/lib/host';

export interface CloudProgressState {
  threadId: string;
  message: string;
  stage?: CloudProgressStage;
  detail?: string;
  step?: number;
  totalSteps?: number;
  /** Distinct stages seen during this startup sequence, in order, so the UI can show completed vs active steps. */
  seenStages: CloudProgressStage[];
  startedAt: number;
}

/**
 * Structured state of what a cloud thread's machine is doing while it gets ready ("Waking cloud sandbox…",
 * "Connecting to cloud sandbox…", "Cloning app…"), or null. Cleared when the host sends an empty message
 * (sandbox ready or failed) or when the thread emits its next event.
 */
export function useCloudProgress(
  threadId: string | null,
  enabled = true,
): CloudProgressState | null {
  const [byThread, setByThread] = useState<Record<string, CloudProgressState>>(
    {},
  );

  useEffect(() => {
    const offProgress = host.onCloudProgress((p: CloudProgressEvent) =>
      setByThread(prev => {
        if (!p.message) {
          if (!(p.threadId in prev)) return prev;
          const next = {...prev};
          delete next[p.threadId];

          return next;
        }

        const existing = prev[p.threadId];
        const prevStages = existing ? existing.seenStages : [];
        const seenStages =
          p.stage && !prevStages.includes(p.stage)
            ? [...prevStages, p.stage]
            : prevStages;

        return {
          ...prev,
          [p.threadId]: {
            threadId: p.threadId,
            message: p.message,
            stage: p.stage,
            detail: p.detail,
            step: p.step,
            totalSteps: p.totalSteps,
            seenStages,
            startedAt: existing ? existing.startedAt : Date.now(),
          },
        };
      }),
    );

    const offEvent = host.onEvent(e =>
      setByThread(prev => {
        if (e.type === 'turn.started' || !(e.sessionId in prev)) return prev;
        const next = {...prev};
        delete next[e.sessionId];

        return next;
      }),
    );

    return () => {
      offProgress();
      offEvent();
    };
  }, []);

  if (!enabled || !threadId) return null;

  return byThread[threadId] ?? null;
}
