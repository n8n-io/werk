import {randomUUID} from 'node:crypto';

import type {VoiceSpeakResult} from '@n8n-werk/protocol/host-api/ipc';

/** 24 kHz mono PCM16. */
const BYTES_PER_MS = 48;
/** Enough to start on, and to bridge the gaps between the pieces that follow. */
const FIRST_BYTES = 200 * BYTES_PER_MS;
/** Nobody asks for the rest any more: the window was closed or lost its connection. */
const UNHEARD_MS = 10_000;

interface Speech {
  /** Made and not handed out yet. */
  ready: Buffer;
  over: boolean;
  error: unknown;
  abort: AbortController;
  /** Wakes whoever waits for more. */
  wake: () => void;
  unheard: NodeJS.Timeout | undefined;
}

export interface Speeches {
  /** Starts a reply and answers with its first moments. `open` gets its sound, or throws why there is none. */
  start: (
    open: (signal: AbortSignal) => Promise<ReadableStream<Uint8Array>>,
  ) => Promise<VoiceSpeakResult>;
  /** What was made since, as soon as there is any. */
  more: (id: string) => Promise<VoiceSpeakResult>;
  stop: (id: string) => VoiceSpeakResult;
}

/**
 * Replies that are played while they are still being made. The page asks for each next piece, which works the same over
 * every connection it can have with its host. `quietMs` is how long the service may stay silent.
 */
export function createSpeeches({
  quietMs,
  unheardMs = UNHEARD_MS,
}: {
  quietMs: number;
  unheardMs?: number;
}): Speeches {
  const speeches = new Map<string, Speech>();
  const nothing: VoiceSpeakResult = {audio: '', id: null};

  const drop = (id: string): void => {
    const speech = speeches.get(id);
    if (!speech) return;
    speeches.delete(id);
    clearTimeout(speech.unheard);
    speech.abort.abort();
    speech.over = true;
    speech.wake();
  };

  const take = async (
    id: string,
    speech: Speech,
    atLeast: number,
  ): Promise<VoiceSpeakResult> => {
    clearTimeout(speech.unheard);

    while (!speech.over && speech.ready.length < atLeast) {
      await new Promise<void>(resolve => {
        speech.wake = resolve;
      });
    }

    // A sample is two bytes, and the network cuts anywhere.
    const whole = speech.ready.length - (speech.ready.length % 2);
    const audio = speech.ready.subarray(0, whole).toString('base64');
    speech.ready = speech.ready.subarray(whole);

    if (speech.over) {
      drop(id);

      return {audio, id: null};
    }

    speech.unheard = setTimeout(() => drop(id), unheardMs);
    speech.unheard.unref();

    return {audio, id};
  };

  return {
    start: async open => {
      const id = randomUUID();
      const abort = new AbortController();
      const late = () =>
        abort.abort(
          new DOMException('The voice took too long', 'TimeoutError'),
        );

      let quiet = setTimeout(late, quietMs);

      const speech: Speech = {
        ready: Buffer.alloc(0),
        over: false,
        error: undefined,
        abort,
        wake: () => {},
        unheard: undefined,
      };

      speeches.set(id, speech);

      const make = async () => {
        const sound = (await open(abort.signal)).getReader();

        for (;;) {
          const {done, value} = await sound.read();
          if (done) return;
          clearTimeout(quiet);
          quiet = setTimeout(late, quietMs);
          speech.ready = Buffer.concat([speech.ready, value]);
          speech.wake();
        }
      };

      void make()
        .catch((err: unknown) => {
          speech.error = err;
        })
        .finally(() => {
          clearTimeout(quiet);
          speech.over = true;
          speech.wake();
        });

      const first = await take(id, speech, FIRST_BYTES);
      // What was made before it broke off is still worth hearing.
      if (speech.error && !first.audio) throw speech.error;

      return first;
    },
    more: async id => {
      const speech = speeches.get(id);

      return speech ? take(id, speech, 2) : nothing;
    },
    stop: id => {
      drop(id);

      return nothing;
    },
  };
}
