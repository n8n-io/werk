import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {LanguageModelV4StreamPart} from '@ai-sdk/provider';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {type ModelMessage, simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {Session, tools as builtinTools} from '../../src/index.ts';

const usage = (input: number) => ({
  inputTokens: {total: input, noCache: input, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
});

const stream = (chunks: LanguageModelV4StreamPart[]) => ({
  stream: simulateReadableStream({chunks}),
});

const listCall = (id: string, input = 10) =>
  stream([
    {type: 'tool-call', toolCallId: id, toolName: 'list_files', input: '{}'},
    {
      type: 'finish',
      usage: usage(input),
      finishReason: {unified: 'tool-calls', raw: 'tool_use'},
    },
  ]);

const reply = (text: string, input = 10) =>
  stream([
    {type: 'text-start', id: 't'},
    {type: 'text-delta', id: 't', delta: text},
    {type: 'text-end', id: 't'},
    {
      type: 'finish',
      usage: usage(input),
      finishReason: {unified: 'stop', raw: 'end_turn'},
    },
  ]);

const results = (history: readonly ModelMessage[]) =>
  history.flatMap(m =>
    m.role === 'tool'
      ? m.content.flatMap(p =>
          p.type === 'tool-result' && p.output.type === 'text'
            ? [p.output.value]
            : [],
        )
      : [],
  );

const firstText = (m: ModelMessage | undefined) =>
  m?.role === 'user' &&
  Array.isArray(m.content) &&
  m.content[0]?.type === 'text'
    ? m.content[0].text
    : String(m?.content);

test('a message step limit and its reminder expire before the next turn', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const session = new Session({
    tools: builtinTools,
    model: new MockLanguageModelV4({
      doStream: [
        listCall('a'),
        listCall('b'),
        listCall('c'),
        listCall('d'),
        reply('Done.'),
      ],
    }),
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'}, {maxSteps: 2});
  assert.equal(results(session.history).length, 2);
  assert.match(results(session.history)[0]!, /last model call/);
  assert.equal((await session.run('continue')).status, 'completed');
  assert.doesNotMatch(results(session.history)[2]!, /last model call/);
});

test('the agent is told when the turn is about to run out of model calls', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const steps = Array.from({length: 9}, (_, i) => listCall(`c${i}`));
  const model = new MockLanguageModelV4({doStream: [...steps, reply('Done.')]});
  const session = new Session({
    tools: builtinTools,
    model,
    maxSteps: 10,
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'});
  const warned = results(session.history).map(r =>
    /Only 5 model calls are left/.test(r),
  );

  // After the fifth call's results, with five calls left; once.
  assert.deepEqual(
    warned.flatMap((w, i) => (w ? [i] : [])),
    [4],
  );

  assert.match(
    results(session.history)[4]!,
    /<system_reminder>\nOnly 5 model calls are left/,
  );
});

test("the agent is warned once as the conversation nears the context window, and again when it's nearly full", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const model = new MockLanguageModelV4({
    doStream: [
      listCall('a', 50_000),
      listCall('b', 82_000),
      listCall('c', 85_000),
      listCall('d', 96_000),
      reply('Done.', 97_000),
    ],
  });

  const session = new Session({
    tools: builtinTools,
    model,
    contextWindow: 100_000,
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'});
  const notes = results(session.history).map(
    r => /<system_reminder>[\s\S]*<\/system_reminder>$/.exec(r)?.[0] ?? '',
  );

  assert.equal(notes[0], '');
  // Includes live tokens from the pending tool result on top of the measured 82_005 tokens.
  assert.match(
    notes[1]!,
    /takes 82% of the model's context window \(82\d\d\d of 100000 tokens\)/,
  );

  assert.equal(notes[2], '');
  assert.match(notes[3]!, /takes 96%.*nearly full\. Wrap up now/);
});

test('a session that compacts on its own is told compaction is coming, not to wrap up', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const model = new MockLanguageModelV4({
    doStream: [
      listCall('a', 50_000),
      listCall('b', 82_000),
      listCall('c', 96_000),
      reply('Done.', 97_000),
    ],
  });

  const session = new Session({
    tools: builtinTools,
    model,
    contextWindow: 100_000,
    // Memory on, compacting at 97% so this turn never reaches it: the notice comes from 87%.
    memory: {
      model: {model: new MockLanguageModelV4()},
      observeAtShare: 2,
      observeMidTurnAtShare: 2,
      waitAtShare: 0.97,
    },
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'});
  const all = results(session.history);
  for (const r of all) assert.doesNotMatch(r, /Wrap up now|nearly full/);
  const told = all.filter(r => /will be compacted automatically/.test(r));
  assert.equal(told.length, 1);
  assert.match(
    told[0]!,
    /takes 9\d% .*At 97%, older history will be compacted automatically.*don't wrap up or suggest a new thread/,
  );
});

test('contextWindowNotes counts a large pending tool result live on step 0', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  // Multi-line file so read_file returns ~16_000 chars (~4_600 tokens), plus system prompt -> >80% of 8_000 window.
  const bigOutput = `${'x'.repeat(80)}\n`.repeat(200);
  const model = new MockLanguageModelV4({
    doStream: [
      stream([
        {
          type: 'tool-call',
          toolCallId: 'big',
          toolName: 'read_file',
          input: JSON.stringify({path: 'big.txt'}),
        },
        {
          type: 'finish',
          usage: {
            inputTokens: {total: 0, noCache: 0, cacheRead: 0, cacheWrite: 0},
            outputTokens: {total: 0, text: 0, reasoning: 0},
          },
          finishReason: {unified: 'tool-calls', raw: 'tool_use'},
        },
      ]),
      reply('Done.', 7_000),
    ],
  });

  writeFileSync(path.join(dir, 'big.txt'), bigOutput);
  const session = new Session({
    tools: builtinTools,
    model,
    contextWindow: 8_000,
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'read big.txt'});
  const [firstResult] = results(session.history);
  assert.match(
    firstResult ?? '',
    /<system_reminder>\nThe conversation now takes \d+% of the model's context window/,
  );
});

test("files the user changes while the agent works are named with the next step's results; the agent's own writes aren't", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const git = (...args: string[]) => execFileSync('git', args, {cwd: dir});
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.email=t@t',
    '-c',
    'user.name=t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  );

  const write = (file: string) =>
    stream([
      {
        type: 'tool-call',
        toolCallId: file,
        toolName: 'write_file',
        input: JSON.stringify({path: file, content: 'mine'}),
      },
      {
        type: 'finish',
        usage: usage(10),
        finishReason: {unified: 'tool-calls', raw: 'tool_use'},
      },
    ]);

  const calls = [write('a.txt'), write('b.txt'), reply('Done.')];
  let n = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      // The user saves a file while the model thinks about its second step.
      if (n === 1) writeFileSync(path.join(dir, 'theirs.txt'), 'x');

      return calls[n++]!;
    },
  });

  const session = new Session({
    tools: builtinTools,
    model,
    policy: 'yolo',
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    watchWorkspace: {intervalMs: 0},
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'go'});
  const [first, second] = results(session.history);
  assert.doesNotMatch(first!, /system_reminder/);
  assert.match(
    second!,
    /<system_reminder>\nWhile you were working, these changed outside this conversation[^]*- theirs\.txt \(new\)/,
  );

  assert.doesNotMatch(second!.split('<system_reminder>')[1]!, /a\.txt|b\.txt/);
});

test('a session resumed from saved history remembers which warnings it gave', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const opts = {
    contextWindow: 100_000,
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  };

  const first = new Session({
    tools: builtinTools,
    ...opts,
    model: new MockLanguageModelV4({
      doStream: [listCall('a', 85_000), reply('Done.', 86_000)],
    }),
  });

  await first.handle({type: 'session.message', text: 'go'});
  assert.match(results(first.history).join(''), /takes 85%/);

  // The same share again, after a restart: already said, so not said again.
  const resumed = new Session({
    tools: builtinTools,
    ...opts,
    history: [...first.history],
    model: new MockLanguageModelV4({
      doStream: [listCall('b', 87_000), reply('Done.', 88_000)],
    }),
  });

  await resumed.handle({type: 'session.message', text: 'more'});
  const later = results(resumed.history).slice(1).join('');
  assert.doesNotMatch(later, /context window/);
});

test("files the user changed between turns are named at the start of the next one; the agent's own changes aren't", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-reminders-'));
  const git = (...args: string[]) => execFileSync('git', args, {cwd: dir});
  git('init', '-q', '-b', 'main');
  git(
    '-c',
    'user.email=t@t',
    '-c',
    'user.name=t',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'init',
  );

  writeFileSync(path.join(dir, 'kept.txt'), 'same');
  const write = (file: string, content: string) =>
    stream([
      {
        type: 'tool-call',
        toolCallId: file,
        toolName: 'write_file',
        input: JSON.stringify({path: file, content}),
      },
      {
        type: 'finish',
        usage: usage(10),
        finishReason: {unified: 'tool-calls', raw: 'tool_use'},
      },
    ]);

  const model = new MockLanguageModelV4({
    doStream: [
      write('agent.txt', 'mine'),
      reply('Wrote it.'),
      reply('Seen.'),
      reply('Quiet.'),
    ],
  });

  const session = new Session({
    tools: builtinTools,
    model,
    policy: 'yolo',
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    watchWorkspace: true,
    onEvent: () => {},
  });

  await session.handle({type: 'session.message', text: 'write agent.txt'});
  writeFileSync(path.join(dir, 'user.txt'), 'theirs');
  await session.handle({type: 'session.message', text: 'next'});
  const note = firstText(session.history.findLast(m => m.role === 'user'));
  assert.match(
    note,
    /^<system_reminder>\nSince your last turn, these changed outside this conversation/,
  );

  assert.match(note, /- user\.txt \(new\)/);
  assert.doesNotMatch(note, /agent\.txt|kept\.txt/);

  // Nothing changed since: the message goes as typed.
  await session.handle({type: 'session.message', text: 'again'});
  assert.equal(
    session.history.findLast(m => m.role === 'user')?.content,
    'again',
  );
});
