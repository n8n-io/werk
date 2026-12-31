import type {
  VoiceRecordingInput,
  VoiceThinkMessage,
} from '@n8n-werk/protocol/host-api/ipc';

import {norm} from './voice-match';
import type {VoiceAppSnapshot} from './voice-types';
import {bytesToBase64} from './ws-realtime-clients';

const BYTES_PER_MS = 48;
/** Kept from before speech is noticed, so the first word is whole. */
const LEAD_MS = 700;
const TAIL_MS = 300;
/** The longest request kept. More is somebody talking to someone else. */
const MAX_MS = 90_000;
/** Saying nearly the same again this soon means the first time went wrong. */
const AGAIN_MS = 25_000;
const MAX_RESULT = 2000;

/** One request from the first word to the reply, as the turns see it. */
export interface VoiceRequestTrace {
  said: string;
  outcome: 'done' | 'ignored' | 'stopped' | 'failed';
  reply: string;
  calls: {name: string; args: unknown; result: string; ms: number}[];
}

export interface VoiceRecorderDeps {
  save: (input: VoiceRecordingInput) => Promise<{id: string}>;
  /** Marks a saved request as gone wrong. */
  mark: (id: string, wrong: 'marked' | 'said again') => Promise<unknown>;
  snapshot: () => VoiceAppSnapshot;
  about: () => Record<string, unknown>;
  now?: () => number;
}

export interface VoiceRecorder {
  audio: (pcm: Uint8Array) => void;
  speechStarted: () => void;
  speechEnded: () => void;
  /** The request is complete: what comes next is another. Returns what ends its recording. */
  taken: (
    said: string,
    before: readonly VoiceThinkMessage[],
  ) => (trace: VoiceRequestTrace) => void;
  /** The user says the last request went wrong. */
  wrong: () => void;
}

/** Whether two requests are nearly the same words. */
function alike(a: string, b: string): boolean {
  const x = new Set(norm(a).split(' ').filter(Boolean));
  const y = new Set(norm(b).split(' ').filter(Boolean));
  if (Math.min(x.size, y.size) < 2) return false;

  return [...x].filter(w => y.has(w)).length / Math.max(x.size, y.size) >= 0.6;
}

/**
 * Keeps each request on this computer: its sound, the app's state when it was said, and what was heard and done. A
 * request that went wrong can then be played to a newer version. Only made when the user turned it on.
 */
export function createVoiceRecorder(deps: VoiceRecorderDeps): VoiceRecorder {
  const now = deps.now ?? Date.now;
  let chunks: {at: number; pcm: Uint8Array}[] = [];
  /** Bytes heard since the start. Chunks and marks are places in that stream. */
  let size = 0;
  let from: number | null = null;
  let until = 0;
  let last: {said: string; at: number; saved: Promise<string | null>} | null =
    null;

  const trim = () => {
    const keep = Math.max(
      (from ?? size) - LEAD_MS * BYTES_PER_MS,
      size - MAX_MS * BYTES_PER_MS,
    );

    chunks = chunks.filter(c => c.at + c.pcm.length > keep);
  };

  const cut = (start: number, end: number): Uint8Array => {
    const parts = chunks.filter(c => c.at + c.pcm.length > start && c.at < end);
    const out = new Uint8Array(parts.reduce((n, c) => n + c.pcm.length, 0));
    const first = parts[0]?.at ?? 0;
    for (const c of parts) out.set(c.pcm, c.at - first);

    return out;
  };

  const mark = (wrong: 'marked' | 'said again') => {
    void last?.saved.then(id => id && deps.mark(id, wrong)).catch(() => {});
  };

  return {
    audio: pcm => {
      chunks.push({at: size, pcm});
      size += pcm.length;
      trim();
    },
    speechStarted: () => {
      from ??= size;
    },
    speechEnded: () => {
      until = size;
    },
    taken: (said, before) => {
      const at = now();

      const sound = cut(
        Math.max(0, (from ?? size) - LEAD_MS * BYTES_PER_MS),
        Math.max(until, from ?? size) + TAIL_MS * BYTES_PER_MS,
      );

      from = null;
      if (last && at - last.at < AGAIN_MS && alike(last.said, said))
        mark('said again');

      let snapshot: VoiceAppSnapshot | null = null;

      try {
        snapshot = structuredClone(deps.snapshot());
      } catch {
        // Kept without the app's state rather than not at all.
      }

      let saved: (id: string | null) => void = () => {};

      last = {
        said,
        at,
        saved: new Promise(resolve => {
          saved = resolve;
        }),
      };

      return trace => {
        const record = JSON.stringify({
          version: 1,
          at: new Date(at).toISOString(),
          ...trace,
          calls: trace.calls.map(c => ({
            ...c,
            result: c.result.slice(0, MAX_RESULT),
          })),
          tookMs: now() - at,
          ...deps.about(),
          before,
          snapshot,
        });

        void deps
          .save({audio: bytesToBase64(sound), record})
          .then(({id}) => saved(id))
          .catch(() => saved(null));
      };
    },
    wrong: () => mark('marked'),
  };
}
