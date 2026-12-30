import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';

/**
 * Plays recorded voice requests to the voice control in this checkout and compares what it would do with what it did.
 * Nothing is changed in any app: calls are answered from the recording.
 *
 *   OPENAI_API_KEY=... pnpm --filter @n8n-werk/desktop voice:replay <recordings folder> [--wrong] [--only <text>]
 *
 * --wrong plays only the ones that went wrong. Add "expected": "what should have happened" to a recording's JSON to have
 * it graded against that; one that went right is graded against what it did then.
 */
import {createHost} from '@n8n-werk/host/create-host';
import {localSandboxes} from '@n8n-werk/host/node';
import type {VoiceThinkMessage} from '@n8n-werk/protocol/host-api/ipc';

import type {VoiceRequestTrace} from '../src/renderer/src/features/voice/voice-recorder.ts';
import {voiceVocabulary} from '../src/renderer/src/features/voice/voice-turn-prompt.ts';
import {createVoiceTurns} from '../src/renderer/src/features/voice/voice-turns.ts';
import type {
  VoiceAppSnapshot,
  VoiceToolResult,
} from '../src/renderer/src/features/voice/voice-types.ts';

interface Recording extends VoiceRequestTrace {
  model: string;
  spokenReplies: boolean;
  languages: string[];
  before: VoiceThinkMessage[];
  snapshot: VoiceAppSnapshot | null;
  wrong?: string;
  expected?: string;
}

interface Replay {
  heard: string;
  calls: {name: string; args: unknown}[];
  reply: string;
  secs: number | null;
}

const PIECE_MS = 40;
const PIECE_BYTES = PIECE_MS * 48;
const SILENCE_MS = 400;
const QUIET_AFTER_MS = 5000;
const LIMIT_MS = 60_000;
const AT_ONCE = 4;

const [folder, ...flags] = process.argv.slice(2);

if (!folder || !process.env.OPENAI_API_KEY) {
  console.error(
    'Usage: OPENAI_API_KEY=... voice:replay <recordings folder> [--wrong] [--only <text>]',
  );

  process.exit(1);
}

const only = flags.includes('--only')
  ? (flags[flags.indexOf('--only') + 1] ?? '').toLowerCase()
  : '';

const dataDir = await mkdtemp(join(tmpdir(), 'loop-voice-replay-'));

const host = await createHost({
  env: {
    dataDir,
    homeDir: dataDir,
    // Nothing is saved here but the feature flag. The key stays in the environment.
    cipher: {encrypt: value => value, decrypt: value => value},
    images: {
      resize: async () => {
        throw new Error('Not used');
      },
    } as never,
    sandboxes: localSandboxes('none'),
  },
});

const {handlers} = host;
await handlers.updateSettings({featureFlags: {voiceControl: true}});

async function play(pcm: Buffer, was: Recording): Promise<Replay> {
  const snapshot = was.snapshot!;
  const now: Replay = {heard: '', calls: [], reply: '', secs: null};
  const answers = [...was.calls];
  let last = Date.now();
  let busy = 0;
  let spokeUntil = 0;

  const acted = () => {
    last = Date.now();
    if (spokeUntil) now.secs ??= (last - spokeUntil) / 1000;
  };

  const session = await handlers.voiceRealtimeSession({
    provider: 'openai',
    vocabulary: voiceVocabulary(snapshot),
    languages: was.languages,
    detectTurns: true,
  });

  const turns = createVoiceTurns({
    before: was.before,
    think: async input => {
      busy++;

      try {
        return await handlers.voiceThink({
          ...input,
          model: was.model,
          threadId: null,
        });
      } finally {
        busy--;
        last = Date.now();
      }
    },
    run: async (name, args): Promise<VoiceToolResult> => {
      acted();
      now.calls.push({name, args});
      const i = answers.findIndex(c => c.name === name);
      const [known] = i < 0 ? [] : answers.splice(i, 1);

      try {
        return JSON.parse(known?.result ?? '') as VoiceToolResult;
      } catch {
        return {ok: true, summary: 'Done'};
      }
    },
    snapshot: () => snapshot,
    spokenReplies: () => was.spokenReplies,
    onHeard: text => {
      now.heard = text;
    },
    onThinking: () => {},
    onReply: text => {
      acted();
      now.reply = text;
    },
    onIgnored: () => {
      acted();
      now.reply = '(ignored)';
    },
    onListening: () => {},
  });

  const ws = new WebSocket(session.wsUrl, session.protocols);

  ws.onmessage = ev => {
    const event = JSON.parse(String(ev.data)) as {
      type: string;
      transcript?: string;
    };

    if (event.type === 'input_audio_buffer.speech_started')
      turns.speechStarted();

    if (event.type === 'input_audio_buffer.speech_stopped') {
      spokeUntil = Date.now() - SILENCE_MS;
      now.secs = null;
      turns.speechEnded(SILENCE_MS);
    }

    if (
      event.type === 'conversation.item.input_audio_transcription.completed'
    ) {
      last = Date.now();
      turns.heard(event.transcript ?? '');
    }
  };

  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = () => reject(new Error("Could not reach OpenAI's service."));
  });

  // At the speed it was spoken, then silence, as from a microphone.
  const began = Date.now();
  const quiet = Buffer.alloc(PIECE_BYTES);

  for (let i = 0; ; i++) {
    const piece = pcm.subarray(i * PIECE_BYTES, (i + 1) * PIECE_BYTES);
    if (!piece.length) last = Math.max(last, began + pcm.length / 48);

    ws.send(
      JSON.stringify({
        type: 'input_audio_buffer.append',
        audio: (piece.length ? piece : quiet).toString('base64'),
      }),
    );

    const done = !piece.length && !busy && Date.now() - last > QUIET_AFTER_MS;
    if (done || Date.now() - began > LIMIT_MS) break;
    await wait(Math.max(0, began + (i + 1) * PIECE_MS - Date.now()));
  }

  turns.stop();
  ws.close();

  return now;
}

/** Whether what it would do now is what should have happened, judged by a model that sees both. */
async function grade(was: Recording, now: Replay) {
  const should =
    was.expected ??
    (was.wrong
      ? ''
      : `The same as then, by any calls that do it: ${JSON.stringify(was.calls.map(({name, args}) => ({name, args})))} ${was.reply}`);

  if (!should) return {right: null, why: 'Went wrong then. Add "expected".'};

  const {calls} = await handlers.voiceThink({
    model: 'gpt-6-sol',
    threadId: null,
    instructions:
      'You grade the voice control of a desktop app. The calls were simulated. Judge only whether they, or the reply when nothing had to be done, are what should have happened. Another way to the same outcome is right, and so is a question before something risky. Call grade once.',
    messages: [
      {
        role: 'user',
        text: JSON.stringify({
          theySaid: was.said,
          shouldHappen: should,
          heardNow: now.heard,
          callsNow: now.calls,
          replyNow: now.reply,
        }).slice(0, 50_000),
      },
    ],
    tools: [
      {
        name: 'grade',
        description: 'Your verdict.',
        parameters: {
          type: 'object',
          properties: {
            right: {type: 'boolean'},
            why: {type: 'string', description: 'Under 20 words.'},
          },
          required: ['right', 'why'],
        },
      },
    ],
  });

  const args = calls[0]?.args as {right?: boolean; why?: string} | undefined;

  return {right: args?.right ?? null, why: args?.why ?? 'No verdict'};
}

const names = (await readdir(folder)).filter(n => n.endsWith('.json')).sort();
const queue: {id: string; was: Recording}[] = [];

for (const name of names) {
  const was = JSON.parse(
    await readFile(join(folder, name), 'utf8'),
  ) as Recording;

  if (!was.snapshot || was.outcome === 'stopped') continue;
  if (flags.includes('--wrong') && !was.wrong) continue;
  if (only && !was.said.toLowerCase().includes(only)) continue;
  queue.push({id: name.slice(0, -'.json'.length), was});
}

let right = 0;
let graded = 0;
const waits: number[] = [];

const next = async (): Promise<void> => {
  const item = queue.shift();
  if (!item) return;
  const {id, was} = item;

  try {
    const sound = await readFile(join(folder, `${id}.wav`));
    const now = await play(sound.subarray(44), was);
    const verdict = await grade(was, now);
    if (verdict.right !== null) graded++;
    if (verdict.right) right++;
    if (now.secs !== null) waits.push(now.secs);
    const mark =
      verdict.right === null ? '?    ' : verdict.right ? 'right' : 'WRONG';

    console.log(
      [
        `${mark} ${id}${was.wrong ? ` (went wrong: ${was.wrong})` : ''}`,
        `  heard  ${was.said}`,
        ...(now.heard === was.said
          ? []
          : [`  now    ${now.heard || '(nothing)'}`]),
        `  did    ${was.calls.map(c => c.name).join(', ') || '(nothing)'} | ${was.reply}`,
        `  now    ${now.calls.map(c => `${c.name} ${JSON.stringify(c.args).slice(0, 200)}`).join(', ') || '(nothing)'} | ${now.reply}`,
        ...(verdict.right ? [] : [`  why    ${verdict.why}`]),
      ].join('\n'),
    );
  } catch (err) {
    console.log(`error ${id}: ${err instanceof Error ? err.message : err}`);
  }

  return next();
};

await Promise.all(Array.from({length: AT_ONCE}, next));
waits.sort((a, b) => a - b);

console.log(
  `\n${right} of ${graded} right${waits.length ? `, first reaction ${waits[waits.length >> 1]!.toFixed(1)}s after the last word (median)` : ''}`,
);

await host.dispose();
await rm(dataDir, {recursive: true, force: true});
process.exit(0);
