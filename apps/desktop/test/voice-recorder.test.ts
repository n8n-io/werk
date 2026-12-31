import assert from 'node:assert/strict';
import {mkdtemp, readdir, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createVoiceRecordings} from '../src/main/voice-recordings.ts';
import {createVoiceRecorder} from '../src/renderer/src/features/voice/voice-recorder.ts';
import type {VoiceAppSnapshot} from '../src/renderer/src/features/voice/voice-types.ts';

const MS = 48;
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

/** A second of sound whose bytes all say which second it is. */
const second = (n: number) => new Uint8Array(1000 * MS).fill(n);

function setup() {
  const saved: {audio: Buffer; record: Record<string, unknown>}[] = [];
  const marks: string[] = [];
  let now = 0;

  const recorder = createVoiceRecorder({
    save: async ({audio, record}) => {
      saved.push({
        audio: Buffer.from(audio, 'base64'),
        record: JSON.parse(record) as Record<string, unknown>,
      });

      return {id: `r${saved.length}`};
    },
    mark: async (id, why) => {
      marks.push(`${id} ${why}`);
    },
    snapshot: () => ({activeThreadTitle: 'Billing'}) as VoiceAppSnapshot,
    about: () => ({model: 'gpt-6-sol'}),
    now: () => now,
  });

  const say = (said: string, at: number) => {
    now = at;
    recorder.speechStarted();
    recorder.speechEnded();

    recorder.taken(
      said,
      [],
    )({
      said,
      outcome: 'done',
      reply: 'Ok.',
      calls: [],
    });
  };

  return {recorder, saved, marks, say};
}

test('a recording has the request, from just before the first word, and not what came before or after', async () => {
  const {recorder, saved} = setup();
  for (const n of [1, 2, 3]) recorder.audio(second(n));
  recorder.speechStarted();
  recorder.audio(second(4));
  // A pause, and more of the same request.
  recorder.speechEnded();
  recorder.speechStarted();
  recorder.audio(second(5));
  recorder.speechEnded();
  recorder.audio(second(6));
  recorder.audio(second(7));

  recorder.taken(
    'Open billing',
    [],
  )({
    said: 'Open billing',
    outcome: 'done',
    reply: 'Billing is open.',
    calls: [{name: 'switch_thread', args: {}, result: 'x'.repeat(9000), ms: 5}],
  });

  await tick();
  assert.deepEqual([...new Set(saved[0]?.audio)], [3, 4, 5, 6]);
  const {record} = saved[0]!;
  assert.equal(record.said, 'Open billing');
  assert.equal(record.model, 'gpt-6-sol');
  assert.deepEqual(record.snapshot, {activeThreadTitle: 'Billing'});
  assert.equal((record.calls as {result: string}[])[0]?.result.length, 2000);
});

test('a request is marked as wrong by its button, or by saying it again soon', async () => {
  const {recorder, marks, say} = setup();
  say('Open the billing thread', 0);
  await tick();
  recorder.wrong();
  await tick();
  assert.deepEqual(marks, ['r1 marked']);

  say('Open the billing thread please', 10_000);
  await tick();
  assert.deepEqual(marks, ['r1 marked', 'r1 said again']);

  // Another request, and the same one much later, are no complaint.
  say('Turn on dark mode', 12_000);
  say('Turn on dark mode', 90_000);
  await tick();
  assert.equal(marks.length, 2);
});

test('recordings stay readable only by the user, and go when asked or after 30 days', async t => {
  const root = await mkdtemp(join(tmpdir(), 'loop-voice-'));
  const dir = join(root, 'voice-recordings');
  t.after(() => rm(root, {recursive: true, force: true}));
  const shown: string[] = [];

  let now = Date.now();
  const day = 24 * 60 * 60 * 1000;

  const kept = createVoiceRecordings({
    dir,
    now: () => now,
    reveal: path => {
      shown.push(path);
    },
  });

  assert.deepEqual(await kept.manage({action: 'status'}), {count: 0, bytes: 0});

  const input = {
    audio: Buffer.from(second(1)).toString('base64'),
    record: JSON.stringify({said: 'Hello'}),
  };

  const {id} = await kept.save(input);
  const sound = await readFile(join(dir, `${id}.wav`));
  assert.equal(sound.toString('latin1', 0, 4), 'RIFF');
  assert.equal(sound.length, 44 + 1000 * MS);

  if (process.platform !== 'win32') {
    assert.equal((await stat(join(dir, `${id}.wav`))).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  }

  await kept.manage({action: 'wrong', id, why: 'marked'});

  assert.deepEqual(
    JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8')),
    {
      said: 'Hello',
      wrong: 'marked',
    },
  );

  // An id is never a path.
  await kept.manage({action: 'wrong', id: '../../secret', why: 'marked'});
  await kept.manage({action: 'show'});
  assert.deepEqual(shown, [dir]);

  now += 20 * day;
  await kept.save(input);
  now += 9 * day;
  await kept.tidy();
  assert.equal((await kept.manage({action: 'status'})).count, 2);

  // Marking one writes its file again, and that must not keep it longer.
  await kept.manage({action: 'wrong', id, why: 'marked'});
  now += 2 * day;
  await kept.tidy();
  assert.equal((await kept.manage({action: 'status'})).count, 1);

  // Past the size limit the oldest go first, also ones an earlier start of the app left.
  const {bytes} = await kept.manage({action: 'status'});

  const small = createVoiceRecordings({
    dir,
    now: () => now,
    reveal: () => {},
    maxBytes: bytes * 2.5,
  });

  const saved: string[] = [];

  for (let i = 0; i < 4; i++) {
    now += 1000;
    saved.push((await small.save(input)).id);
  }

  assert.deepEqual(
    (await readdir(dir)).filter(f => f.endsWith('.wav')).sort(),
    saved.slice(-2).map(s => `${s}.wav`),
  );

  assert.equal((await kept.manage({action: 'delete'})).count, 0);
  assert.deepEqual(await readdir(dir), []);
});
