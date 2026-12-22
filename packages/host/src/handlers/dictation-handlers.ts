import {randomUUID} from 'node:crypto';

import {
  minimalReasoning,
  priceCall,
  providerHeadersFor,
  resolveModel,
  transcribeAudio,
} from '@n8n-werk/core';
import {
  type CallUsage,
  type ModelPrice,
  OPENAI_DICTATION_ID,
} from '@n8n-werk/protocol';
import type {DictationEvent} from '@n8n-werk/protocol/host-api/types';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {extractApiError, toWebSocketBase} from './voice-handlers';

const OPENAI_MODEL = 'gpt-4o-mini-transcribe';
/** OpenAI's published rates (USD per million tokens), typed in by hand: models.dev doesn't list it. */
const OPENAI_PRICE: ModelPrice = {input: 3, output: 5};
const SAMPLE_RATE = 24_000;
const OPEN_TIMEOUT_MS = 15_000;
const FINISH_TIMEOUT_MS = 5_000;
/** No audio for this long means the window went away without a stop. The mic sends about 11 chunks a second. */
const IDLE_TIMEOUT_MS = 10_000;
/** Eight minutes of speech (23 MB), under the 25 MB that OpenAI's transcription endpoint takes in one request. */
const MAX_RECORDING_BYTES = SAMPLE_RATE * 2 * 480;

interface Session {
  audio(pcm: Buffer): void;
  stop(cancel: boolean): void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
type Emit = (event: DistributiveOmit<DictationEvent, 'id'>) => void;

/**
 * Dictation runs here, not in the window: the host holds the keys, and reaches providers without the page's network
 * rules. Live transcription goes over OpenAI Realtime; any other model that takes audio in gets the whole recording once
 * the user stops.
 */
export function dictationHandlers(
  ctx: AppContext,
): Pick<Handlers, 'dictationStart' | 'dictationAudio' | 'dictationStop'> {
  const sessions = new Map<string, Session>();
  /** Per session: drops it when the window stops sending audio without a stop, e.g. on a reload. */
  const watchdogs = new Map<string, NodeJS.Timeout>();

  const watch = (id: string) => {
    clearTimeout(watchdogs.get(id));
    watchdogs.set(
      id,
      setTimeout(() => sessions.get(id)?.stop(true), IDLE_TIMEOUT_MS),
    );
  };

  const unwatch = (id: string) => {
    clearTimeout(watchdogs.get(id));
    watchdogs.delete(id);
  };

  return {
    async dictationStart(modelId: string | null) {
      if (!ctx.settings.featureFlag('dictation'))
        throw new Error(
          'Dictation is off. Turn on the Dictation feature flag in Settings → Feature flags.',
        );
      const options = ctx.settings.dictationModels();
      const pick = options.find(o => o.id === modelId) ?? options[0];
      if (!pick)
        throw new Error(
          'No connected model can dictate. Connect OpenAI, Google, OpenRouter or a gateway in Settings → Models.',
        );

      const id = randomUUID();
      let ended = false;

      const emit: Emit = event => {
        if (ended) return;

        if (event.type === 'end') {
          ended = true;
          sessions.delete(id);
          unwatch(id);
        }

        ctx.events.push('dictationEvent', {...event, id} as DictationEvent);
      };

      const batch = () =>
        record(
          pick.id === OPENAI_DICTATION_ID
            ? audio => transcribeWithOpenAI(ctx, audio)
            : audio => transcribeWithModel(ctx, pick.id, audio),
          emit,
        );

      // A live socket that won't open (a gateway without realtime) still leaves the recording route.
      const session = pick.live
        ? await openLive(ctx, emit, batch()).catch((err: unknown) => {
            console.warn(
              '[dictation] live transcription failed to open; recording instead.',
              err,
            );

            return batch();
          })
        : batch();

      // The live socket closed while it opened: the window already got `end`.
      if (ended) return {id};
      sessions.set(id, session);
      watch(id);

      return {id};
    },

    dictationAudio(id: string, base64: string) {
      const session = sessions.get(id);
      if (!session) return;
      watch(id);
      session.audio(Buffer.from(base64, 'base64'));
    },

    dictationStop(id: string, cancel: boolean) {
      unwatch(id);
      sessions.get(id)?.stop(cancel);
    },
  };
}

/**
 * Live: OpenAI Realtime over a WebSocket, set up to transcribe only, itself or through a gateway. Resolves once the
 * socket is open. `fallback` keeps the audio too: if no text came back live, it transcribes the recording on stop.
 */
async function openLive(
  ctx: AppContext,
  emit: Emit,
  fallback: Session,
): Promise<Session> {
  const conn = ctx.settings.openaiDictationConnection();
  if (!conn) throw new Error('No OpenAI endpoint for live dictation.');

  // A gateway picks the upstream from the model in the URL; OpenAI itself takes it from the session.
  const model = conn.modelPrefix + OPENAI_MODEL;
  const url = `${toWebSocketBase(conn.baseURL ?? 'https://api.openai.com/v1')}/realtime?intent=transcription${conn.modelPrefix ? `&model=${encodeURIComponent(model)}` : ''}`;
  const session = {
    type: 'transcription',
    audio: {
      input: {
        format: {type: 'audio/pcm', rate: SAMPLE_RATE},
        transcription: {model},
        noise_reduction: {type: 'near_field'},
        turn_detection: {type: 'server_vad', silence_duration_ms: 500},
      },
    },
  };

  // Node's WebSocket takes headers, so the key goes in `Authorization`. The cast is for the desktop build, which checks
  // this file against the DOM's WebSocket type.
  const ws = new WebSocket(url, {
    protocols: ['realtime'],
    headers: openaiHeaders(conn),
  } as unknown as string[]);

  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('OpenAI Realtime did not answer.'));
    }, OPEN_TIMEOUT_MS);

    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });

    ws.addEventListener('close', e => {
      clearTimeout(timer);
      reject(
        new Error(
          `OpenAI Realtime closed the connection${e.reason ? `: ${e.reason}` : ` (${e.code})`}.`,
        ),
      );
    });
  });

  ws.send(JSON.stringify({type: 'session.update', session}));

  const seen = new Set<string>();
  /** Speech the server took in and has not transcribed yet, by item id. */
  const pending = new Set<string>();
  const used = {input: 0, output: 0};
  let stopping = false;
  let cancelled = false;
  /** The stop's commit has no answer yet: it can still add the last words. */
  let committing = false;
  let finishTimer: NodeJS.Timeout | undefined;

  let finished = false;

  const finish = () => {
    if (finished) return;
    finished = true;
    clearTimeout(finishTimer);
    ws.close();
    recordUsage(ctx, used, conn);
    // The fallback ends the session: dropping its recording when live text came, else transcribing it.
    fallback.stop(cancelled || seen.size > 0);
  };

  const settle = () => {
    if (stopping && !committing && !pending.size) finish();
  };

  const fail = (message: string) => {
    // With no live text yet, the fallback still transcribes the recording, so the error would only alarm.
    if (!stopping && seen.size) emit({type: 'error', message});
    finish();
  };

  ws.addEventListener('message', ({data}) => {
    if (typeof data !== 'string') return;
    let msg: RealtimeEvent;

    try {
      msg = JSON.parse(data) as RealtimeEvent;
    } catch {
      return;
    }

    const item = msg.item_id ?? '';

    switch (msg.type) {
      case 'input_audio_buffer.committed':
        pending.add(item);
        committing = false;
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (!msg.delta) break;
        emit({type: 'text', text: msg.delta, segmentStart: !seen.has(item)});
        seen.add(item);
        break;
      case 'conversation.item.input_audio_transcription.completed':
        // Models that don't stream send the whole text here only.
        if (!seen.has(item) && msg.transcript?.trim())
          emit({type: 'text', text: msg.transcript.trim(), segmentStart: true});
        seen.add(item);
        used.input += msg.usage?.input_tokens ?? 0;
        used.output += msg.usage?.output_tokens ?? 0;
        pending.delete(item);
        settle();
        break;
      case 'conversation.item.input_audio_transcription.failed':
        pending.delete(item);
        if (!stopping) fail(msg.error?.message ?? 'Dictation failed.');
        else settle();
        break;
      case 'error':
        // The server already took the last words when the user stopped, so the stop's commit found nothing.
        if (msg.error?.code === 'input_audio_buffer_commit_empty') {
          committing = false;
          settle();
          break;
        }

        fail(msg.error?.message ?? 'Dictation failed.');
        break;
    }
  });

  ws.addEventListener('close', e => {
    if (!finished)
      fail(
        `OpenAI Realtime closed the connection${e.reason ? `: ${e.reason}` : ''}.`,
      );
  });

  return {
    audio(pcm) {
      if (stopping) return;
      // Once live text comes, the recording won't be needed.
      if (!seen.size) fallback.audio(pcm);
      if (ws.readyState === WebSocket.OPEN)
        ws.send(
          JSON.stringify({
            type: 'input_audio_buffer.append',
            audio: pcm.toString('base64'),
          }),
        );
    },
    stop(cancel) {
      if (stopping) return;
      stopping = true;
      cancelled = cancel;
      if (cancel || ws.readyState !== WebSocket.OPEN) return finish();
      // Transcribe what was said since the last pause now, rather than wait for the server to hear one.
      ws.send(JSON.stringify({type: 'input_audio_buffer.commit'}));
      committing = true;
      finishTimer = setTimeout(finish, FINISH_TIMEOUT_MS);
    },
  };
}

type OpenAIConnection = NonNullable<
  ReturnType<AppContext['settings']['openaiDictationConnection']>
>;

/** The key, plus whatever the provider (e.g. a gateway) also wants on each request. */
function openaiHeaders(conn: OpenAIConnection): Record<string, string> {
  return {
    Authorization: `Bearer ${conn.apiKey}`,
    ...providerHeadersFor(conn.providerId, {apiKey: conn.apiKey}),
  };
}

/** One ledger line per OpenAI session or request, so dictation counts toward spend like any model call. */
function recordUsage(
  ctx: AppContext,
  used: {input: number; output: number},
  conn: OpenAIConnection,
) {
  if (!used.input && !used.output) return;
  const usage: CallUsage = {
    input: used.input,
    noCache: used.input,
    cacheRead: 0,
    cacheWrite: 0,
    output: used.output,
  };

  const apiModel = conn.modelPrefix + OPENAI_MODEL;

  try {
    ctx.usage.record({
      v: 1,
      at: Date.now(),
      feature: 'dictation',
      modelId: `${conn.providerId}/${apiModel}`,
      modelName: 'GPT-4o mini Transcribe',
      providerId: conn.providerId,
      apiModel,
      status: 'ok',
      usage,
      price: OPENAI_PRICE,
      cost: priceCall(usage, OPENAI_PRICE),
    });
  } catch (err) {
    // Spend tracking must never break dictation.
    console.warn('[dictation] failed to record usage.', err);
  }
}

/**
 * Not live: keeps the speech, then transcribes the whole recording once the user stops. One request for the whole
 * recording; send each utterance on a pause if waiting until the end feels slow.
 */
function record(
  transcribe: (wav: Buffer) => Promise<string>,
  emit: Emit,
): Session {
  const chunks: Buffer[] = [];
  let size = 0;
  let stopped = false;
  let full = false;

  return {
    audio(pcm) {
      if (stopped || full) return;

      if (size + pcm.length > MAX_RECORDING_BYTES) {
        full = true;
        emit({
          type: 'error',
          message: 'Dictation stops at 8 minutes.',
        });

        return;
      }

      chunks.push(pcm);
      size += pcm.length;
    },
    stop(cancel) {
      if (stopped) return;
      stopped = true;
      if (cancel || !size) return emit({type: 'end'});

      void transcribe(wav(Buffer.concat(chunks)))
        .then(text => {
          if (text) emit({type: 'text', text, segmentStart: true});
        })
        .catch((err: unknown) =>
          emit({
            type: 'error',
            message: err instanceof Error ? err.message : 'Dictation failed.',
          }),
        )
        .finally(() => emit({type: 'end'}));
    },
  };
}

/** OpenAI's transcription endpoint, itself or through a gateway that routes to it. */
async function transcribeWithOpenAI(
  ctx: AppContext,
  audio: Buffer,
): Promise<string> {
  const conn = ctx.settings.openaiDictationConnection();
  if (!conn) throw new Error('OpenAI is no longer connected.');
  const form = new FormData();
  form.set('model', conn.modelPrefix + OPENAI_MODEL);
  form.set(
    'file',
    new Blob([new Uint8Array(audio)], {type: 'audio/wav'}),
    'speech.wav',
  );

  const base = (conn.baseURL ?? 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  );

  const res = await fetch(`${base}/audio/transcriptions`, {
    method: 'POST',
    headers: openaiHeaders(conn),
    body: form,
    signal: AbortSignal.timeout(120_000),
  });

  const body = await res.text();
  if (!res.ok)
    throw new Error(extractApiError('Transcription', res.status, body));
  let parsed: RealtimeEvent & {text?: string};

  try {
    parsed = JSON.parse(body) as RealtimeEvent & {text?: string};
  } catch {
    throw new Error('Transcription returned an unreadable response.');
  }

  recordUsage(
    ctx,
    {
      input: parsed.usage?.input_tokens ?? 0,
      output: parsed.usage?.output_tokens ?? 0,
    },
    conn,
  );

  return parsed.text?.trim() ?? '';
}

/** Any model that takes audio in, metered like any other call under `dictation`. */
async function transcribeWithModel(
  ctx: AppContext,
  modelId: string,
  audio: Buffer,
): Promise<string> {
  const conn = ctx.settings.connection(modelId);
  if (!conn) throw new Error('The dictation model is no longer connected.');
  const resolved = resolveModel(
    minimalReasoning(conn.config),
    conn.keys,
    conn.env,
    {oneShot: true},
    {feature: 'dictation'},
  );

  return transcribeAudio({
    model: resolved.model,
    providerOptions: resolved.providerOptions,
    wav: audio,
  });
}

/** 16-bit mono PCM in a WAV container, the audio format models take most widely. */
function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);

  return Buffer.concat([header, pcm]);
}

interface RealtimeEvent {
  type?: string;
  item_id?: string;
  delta?: string;
  transcript?: string;
  usage?: {input_tokens?: number; output_tokens?: number};
  error?: {message?: string; code?: string};
}
