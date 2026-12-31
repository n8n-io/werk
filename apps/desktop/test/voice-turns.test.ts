import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';

import type {
  VoiceThinkMessage,
  VoiceThinkResult,
} from '@n8n-werk/protocol/host-api/ipc';

import {
  isEcho,
  scoreMatch,
} from '../src/renderer/src/features/voice/voice-match.ts';
import {createVoiceTurns} from '../src/renderer/src/features/voice/voice-turns.ts';
import type {
  VoiceAppSnapshot,
  VoiceToolResult,
} from '../src/renderer/src/features/voice/voice-types.ts';

const snapshot = {
  activeWorkspaceId: 'w1',
  activeProjectName: 'Loop',
  activeThreadId: 't1',
  activeThreadTitle: 'Voice',
  activeThreadRunning: false,
  activeView: 'conversation',
  sidebarOpen: true,
  panelOpen: false,
  panelTab: 'files',
  modelId: null,
  modelName: null,
  effort: null,
  pendingApproval: null,
  projects: [],
  threads: [],
  bots: [],
  models: [],
} as unknown as VoiceAppSnapshot;

const call = (name: string, args: Record<string, unknown> = {}) => ({
  text: '',
  calls: [{id: `c-${name}-${JSON.stringify(args)}`, name, args}],
});

const say = (text: string): VoiceThinkResult => ({text, calls: []});
const tick = (ms = 5) => new Promise(resolve => setTimeout(resolve, ms));

/** Waits for something the turn does by itself, however busy the machine is. */
async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 600 && !done(); i++) await tick(5);
  assert.ok(done(), 'it never happened');
}

function setup(
  think: (said: string, last: VoiceThinkMessage) => VoiceThinkResult,
  opts: {
    thinkMs?: number;
    run?: (name: string, active: () => boolean) => Promise<VoiceToolResult>;
  } = {},
) {
  const ran: string[] = [];
  const replies: string[] = [];
  const heard: string[] = [];
  const asked: VoiceThinkMessage[][] = [];
  const ignored: string[] = [];

  const turns = createVoiceTurns({
    think: async ({messages}) => {
      asked.push(messages);
      await tick(opts.thinkMs ?? 1);
      const last = messages.at(-1)!;
      const said = messages.findLast(m => m.role === 'user')!;
      const text = said.role === 'user' ? said.text : '';

      return think(/They said: "(.*)"$/s.exec(text)?.[1] ?? text, last);
    },
    run: async (name, args, active) => {
      ran.push(`${name}:${Object.values(args).join(',')}`);

      return opts.run?.(name, active) ?? {ok: true, summary: 'Done'};
    },
    snapshot: () => snapshot,
    spokenReplies: () => false,
    onHeard: text => heard.push(text),
    onThinking: () => {},
    onReply: text => replies.push(text),
    onIgnored: () => ignored.push(heard.at(-1) ?? ''),
    onListening: () => {},
  });

  return {turns, ran, replies, heard, asked, ignored};
}

const opener = (said: string, last: VoiceThinkMessage) =>
  last.role === 'tool'
    ? say('Opened.')
    : /the$/i.test(said)
      ? call('wait_for_more')
      : call('switch_thread', {query: said});

/** Lets mocked time pass in small steps, with everything that waits for it. */
async function pass(t: TestContext, ms: number): Promise<void> {
  for (let at = 0; at < ms; at += 50) {
    t.mock.timers.tick(50);
    for (let i = 0; i < 5; i++) await new Promise(setImmediate);
  }
}

test('a correction that takes long to say is waited for', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const {turns, ran} = setup((said, last) =>
    last.role === 'tool' ? say('Done.') : call('complete_task', {said}),
  );

  turns.speechStarted();
  turns.speechEnded(0);
  turns.heard('Finish the invoice task');
  await pass(t, 1000);
  turns.speechStarted();
  await pass(t, 45_000);
  assert.deepEqual(ran, [], 'they are still talking');

  turns.speechEnded(0);
  turns.heard('no, I mean the one for March');
  await pass(t, 5000);
  assert.deepEqual(ran, [
    'complete_task:Finish the invoice task no, I mean the one for March',
  ]);
});

test('noise that never becomes words does not hold a request forever', async t => {
  t.mock.timers.enable({apis: ['setTimeout', 'Date']});
  const {turns, ran} = setup((said, last) =>
    last.role === 'tool' ? say('Done.') : call('complete_task', {said}),
  );

  turns.speechStarted();
  turns.speechEnded(0);
  turns.heard('Finish the invoice task');
  await pass(t, 500);
  turns.speechStarted();
  turns.speechEnded(0);
  await pass(t, 40_000);
  assert.deepEqual(ran, ['complete_task:Finish the invoice task']);
});

test('stopping does not wait for the rest of the sentence', async () => {
  let running = true;

  const {turns, replies} = setup(
    (said, last) =>
      last.role === 'tool'
        ? say('Stopped.')
        : /stop/i.test(said)
          ? call('stop_work')
          : call('do_on_screen', {outcome: said}),
    {
      run: async (_name, active) => {
        while (active()) await tick();
        running = false;

        return {ok: false, summary: 'Stopped'};
      },
    },
  );

  turns.speechStarted();
  turns.speechEnded(10_000);
  turns.heard('Set up my sheet');
  await tick(50);
  turns.speechStarted();
  turns.heard('Stop');
  turns.speechStarted();
  await until(() => !running && replies.includes('Stopped.'));
});

test('a pause in the middle of a sentence joins both halves into one request', async () => {
  const {turns, ran, replies, heard} = setup(opener);

  turns.speechStarted();
  turns.heard('Open the');
  await tick(20);
  assert.deepEqual(ran, []);
  turns.speechStarted();
  turns.heard('invoice thread');
  await until(() => replies.length === 1);

  assert.deepEqual(ran, ['switch_thread:Open the invoice thread']);
  assert.deepEqual(heard, ['Open the', 'Open the invoice thread']);
  assert.deepEqual(replies, ['Opened.']);
  turns.stop();
});

test('nothing runs while the user is still talking', async () => {
  const {turns, ran} = setup(opener);

  turns.speechStarted();
  turns.heard('Open Slack');
  turns.speechStarted();
  await tick(30);
  assert.deepEqual(ran, []);

  turns.heard('no wait, Mail');
  await until(() => ran.length === 1);
  assert.deepEqual(ran, ['switch_thread:Open Slack no wait, Mail']);
  turns.stop();
});

test('talking on before the first words are written down still holds them back', async () => {
  const {turns, ran} = setup(opener);

  turns.speechStarted();
  turns.speechStarted();
  turns.heard('Open Slack');
  await tick(30);
  assert.deepEqual(ran, []);

  turns.heard('in the browser');
  await until(() => ran.length === 1);
  assert.deepEqual(ran, ['switch_thread:Open Slack in the browser']);
  turns.stop();
});

test('a change waits for a longer silence than opening something', async () => {
  const {turns, ran} = setup((said, last) =>
    last.role === 'tool'
      ? say('Sent.')
      : call(said.startsWith('Tell') ? 'send_message' : 'switch_thread', {
          said,
        }),
  );

  turns.speechStarted();
  turns.speechEnded(400);
  turns.heard('Tell it to stop');
  await tick(60);
  assert.deepEqual(ran, []);

  turns.speechStarted();
  turns.speechEnded(400);
  turns.heard('making sounds');
  await until(() => ran.length === 1);
  assert.deepEqual(ran, ['send_message:Tell it to stop making sounds']);
  turns.stop();
});

test('a setting is changed only after the longer silence, reading one is not held back', async () => {
  for (const [code, waits] of [
    ["return await app.settings.set({'Reduce motion': true})", true],
    ["return await app.tool('werk_threads', {action: 'unschedule'})", true],
    ["return await app.settings.get('Reduce motion')", false],
  ] as const) {
    const {turns, ran} = setup((_said, last) =>
      last.role === 'tool' ? say('Ok.') : call('run_app_script', {code}),
    );

    turns.speechStarted();
    turns.speechEnded(400);
    turns.heard('Less motion');
    await tick(80);
    assert.equal(ran.length === 0, waits, code);
    turns.stop();
  }
});

test('noise and thinking sounds neither run nor change a request', async () => {
  const {turns, ran, heard, asked} = setup(opener);

  turns.speechStarted();
  turns.heard('Um.');
  await tick(10);
  assert.equal(asked.length, 0);

  turns.speechStarted();
  turns.heard('Open Slack');
  turns.speechStarted();
  turns.heard('');
  await until(() => ran.length === 1);
  assert.deepEqual(ran, ['switch_thread:Open Slack']);
  assert.deepEqual(heard, ['Open Slack']);
  turns.stop();
});

test('talk meant for someone else does nothing and is forgotten', async () => {
  const {turns, ran, replies, asked, ignored} = setup((said, last) =>
    said.includes('call you back') ? call('not_for_me') : opener(said, last),
  );

  turns.heard("I'll call you back");
  await tick(20);
  assert.deepEqual([ran, replies], [[], []]);
  assert.deepEqual(ignored, ["I'll call you back"]);

  turns.heard('Open Mail');
  await until(() => ran.length === 1);
  assert.deepEqual(ran, ['switch_thread:Open Mail']);
  // Kept for what comes next: "okay, bye" after this is still the phone call.
  assert.deepEqual(asked[1]![0], {role: 'user', text: "I'll call you back"});
  turns.stop();
});

test('half a sentence is settled when nothing more comes', async () => {
  const {turns, replies} = setup(opener);

  turns.heard('Open the');
  await until(() => replies.length === 1);
  assert.deepEqual(replies, ["I didn't catch the rest."]);
  turns.stop();
});

test('"stop" reaches work that is still running, and work on one screen never overlaps', async () => {
  let running = 0;
  let most = 0;

  const {turns, replies, asked} = setup(
    (said, last) => {
      if (last.role === 'tool') return say(`Did ${said}`);

      return said === 'stop' ? call('stop_work') : call('do_on_screen', {said});
    },
    {
      run: async (_name, active) => {
        most = Math.max(most, ++running);
        while (active()) await tick(2);
        running--;

        return {ok: false, summary: 'Stopped'};
      },
    },
  );

  turns.heard('make a list');
  await until(() => running === 1);
  turns.heard('add coffee');
  await until(() => asked.length === 2);
  await tick(15);
  turns.heard('stop');
  await until(() => replies.length === 1 && running === 0);

  const last = asked[2]!.at(-1)!;
  assert.match(
    last.role === 'user' ? last.text : '',
    /Still working on:\n- make a list\n- add coffee/,
  );

  assert.equal(most, 1);
  assert.equal(running, 0);
  assert.deepEqual(replies, ['Did stop']);
  turns.stop();
});

test('a reply that comes back through the microphone is not a request', () => {
  assert.equal(
    isEcho(
      'Recall benchmark is waiting.',
      'Recall benchmark is waiting for you.',
    ),
    true,
  );

  assert.equal(isEcho('yes', 'Say yes to reset everything.'), false);
  assert.equal(
    isEcho('open the recall benchmark', 'Recall benchmark is waiting for you.'),
    false,
  );
});

test('names match in any script, with or without accents', () => {
  assert.equal(scoreMatch('請求書を送る', '請求書を送る'), 100);
  assert.equal(scoreMatch('請求書を送る', '電車を予約'), 0);
  assert.equal(scoreMatch('Счёт для Анны', 'счет для анны'), 100);
  assert.equal(scoreMatch('Café booking', 'cafe booking'), 100);
  assert.equal(scoreMatch('नमस्ते', 'नमस्ता'), 0);
});
