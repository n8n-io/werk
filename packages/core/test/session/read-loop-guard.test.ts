import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test, type TestContext} from 'node:test';

import type {LanguageModelV4StreamPart} from '@ai-sdk/provider';
import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {type ModelMessage, simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {ReadLoopGuard} from '../../src/control/loop/read-loop-guard.ts';
import {
  scriptModeProvider,
  Session,
  tools as builtinTools,
} from '../../src/index.ts';
import {tempSandbox} from '../helpers.ts';

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

const stream = (chunks: LanguageModelV4StreamPart[]) => ({
  stream: simulateReadableStream({chunks}),
});

const toolCall = (
  id: string,
  toolName: string,
  input: Record<string, unknown>,
) =>
  stream([
    {type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input)},
    {
      type: 'finish',
      usage,
      finishReason: {unified: 'tool-calls', raw: 'tool_use'},
    },
  ]);

const reply = (text: string) =>
  stream([
    {type: 'text-start', id: 't'},
    {type: 'text-delta', id: 't', delta: text},
    {type: 'text-end', id: 't'},
    {
      type: 'finish',
      usage,
      finishReason: {unified: 'stop', raw: 'end_turn'},
    },
  ]);

const toolResults = (history: readonly ModelMessage[]) =>
  history.flatMap(m =>
    m.role === 'tool'
      ? m.content.flatMap(p =>
          p.type === 'tool-result' &&
          (p.output.type === 'text' || p.output.type === 'error-text')
            ? [p.output.value]
            : [],
        )
      : [],
  );

test('ReadLoopGuard warns once then pauses after consecutive read-only steps', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 3,
    stopAfterSteps: 5,
    warnAfterRepeats: 10,
    stopAfterRepeats: 20,
  });

  assert.equal(guard.record([{tool: 'list_files', input: {}}]).kind, 'ok');
  assert.equal(
    guard.record([{tool: 'search', input: {pattern: 'a'}}]).kind,
    'ok',
  );

  const warn = guard.record([{tool: 'list_files', input: {}}]);
  assert.equal(warn.kind, 'warn');
  if (warn.kind === 'warn') assert.match(warn.message, /3 consecutive steps/);

  // Only warns once per streak.
  assert.equal(guard.record([{tool: 'list_files', input: {}}]).kind, 'ok');

  const stop = guard.record([{tool: 'list_files', input: {}}]);
  assert.equal(stop.kind, 'stop');

  if (stop.kind === 'stop') {
    assert.match(stop.reason, /^Paused: /);
    assert.match(stop.reason, /read for 5 steps in a row/);
  }
});

test('ReadLoopGuard counts re-reads of lines already read, not pages of the same file', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 50,
    stopAfterSteps: 100,
    warnAfterRepeats: 2,
    stopAfterRepeats: 4,
  });

  const read = (offset: number, limit: number) =>
    guard.record([{tool: 'read_file', input: {path: 'a.ts', offset, limit}}]);

  // Paging through a long file, even with pages sharing an edge line, is not a loop.
  for (const offset of [1, 100, 199, 298, 397, 496])
    assert.equal(read(offset, 100).kind, 'ok');

  assert.equal(read(1, 100).kind, 'ok');

  const warn = read(20, 50);
  assert.equal(warn.kind, 'warn');
  if (warn.kind === 'warn')
    assert.match(
      warn.message,
      /re-read lines of `a\.ts` you already read 2 times/,
    );

  assert.equal(read(150, 100).kind, 'ok');

  const stop = read(1, 100);
  assert.equal(stop.kind, 'stop');
  if (stop.kind === 'stop')
    assert.match(stop.reason, /re-read parts of a\.ts 4 times/);
});

test('ReadLoopGuard counts the same search run again as a repeat', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 50,
    stopAfterSteps: 100,
    warnAfterRepeats: 1,
    stopAfterRepeats: 2,
  });

  const search = (pattern: string) =>
    guard.record([{tool: 'search', input: {pattern}}]);

  assert.equal(search('foo').kind, 'ok');
  assert.equal(search('bar').kind, 'ok');
  assert.equal(search('foo').kind, 'warn');

  const stop = search('foo');
  assert.equal(stop.kind, 'stop');
  if (stop.kind === 'stop') assert.match(stop.reason, /same search 3 times/);
});

test('ReadLoopGuard resets its streak when any non-read tool runs', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 2,
    stopAfterSteps: 3,
    warnAfterRepeats: 2,
    stopAfterRepeats: 3,
  });

  assert.equal(
    guard.record([{tool: 'read_file', input: {path: 'a.ts'}}]).kind,
    'ok',
  );

  assert.equal(
    guard.record([{tool: 'read_file', input: {path: 'a.ts'}}]).kind,
    'warn',
  );

  // Any non-read tool resets both step count and per-file counts, and allows warning again later.
  assert.equal(
    guard.record([
      {tool: 'read_file', input: {path: 'a.ts'}},
      {tool: 'edit_file', input: {path: 'a.ts'}},
    ]).kind,
    'ok',
  );

  assert.equal(
    guard.record([{tool: 'read_file', input: {path: 'a.ts'}}]).kind,
    'ok',
  );

  assert.equal(
    guard.record([{tool: 'read_file', input: {path: 'a.ts'}}]).kind,
    'warn',
  );
});

test('Session injects a warning reminder and pauses a read-only loop before maxSteps', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-read-loop-'));
  writeFileSync(path.join(dir, 'app.ts'), 'export const x = 1;\n');

  const events: CoreEvent[] = [];
  const model = new MockLanguageModelV4({
    doStream: [
      toolCall('c1', 'read_file', {path: 'app.ts'}),
      toolCall('c2', 'read_file', {path: 'app.ts'}),
      toolCall('c3', 'read_file', {path: 'app.ts'}),
      toolCall('c4', 'read_file', {path: 'app.ts'}),
      reply('should not be reached'),
    ],
  });

  const session = new Session({
    model,
    tools: builtinTools,
    maxSteps: 50,
    readLoopGuard: {
      warnAfterSteps: 20,
      stopAfterSteps: 30,
      warnAfterRepeats: 2,
      stopAfterRepeats: 3,
    },
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: e => events.push(e),
  });

  const result = await session.run('fix app.ts');

  assert.equal(result.status, 'step-limit');
  assert.match(
    result.error ?? '',
    /^Paused: .*re-read parts of app\.ts 3 times/,
  );

  const finished = events.find(e => e.type === 'turn.finished');
  assert.equal(finished?.type, 'turn.finished');

  if (finished?.type === 'turn.finished') {
    assert.equal(finished.status, 'step-limit');
    assert.equal(finished.error, result.error);
  }

  const outputs = toolResults(session.history);
  assert.equal(outputs.length, 4);
  assert.doesNotMatch(outputs[1] ?? '', /stop re-reading/);
  assert.match(outputs[2] ?? '', /<system_reminder>[\s\S]*stop re-reading/);
  assert.doesNotMatch(outputs[3] ?? '', /stop re-reading/);
});

async function runScriptReads(
  t: TestContext,
  script: (i: number) => {title: string; code: string},
  afterRead?: (file: string, callId: string) => void,
) {
  const {dir, sandbox} = tempSandbox();
  const file = path.join(dir, 'data.txt');
  writeFileSync(file, Array(12).fill('same').join('\n'));

  const model = new MockLanguageModelV4({
    doStream: [
      ...Array.from({length: 12}, (_, i) =>
        toolCall(`c${i}`, 'run_script', script(i)),
      ),
      reply('Done'),
    ],
  });

  const session = new Session({
    model,
    sandbox,
    policy: 'read-only',
    watchWorkspace: false,
    loadTools: async () => scriptModeProvider(),
    onEvent(event) {
      if (event.type !== 'tool.finished') return;
      assert.ok(event.ok, event.output);
      afterRead?.(file, event.callId);
    },
  });

  t.after(() => {
    session.dispose();
    rmSync(dir, {recursive: true, force: true});
  });

  const result = await session.run('Read data.txt');

  return {result, outputs: toolResults(session.history)};
}

test('Script Mode warns once and pauses repeated reads with different titles and comments', async t => {
  const {result, outputs} = await runScriptReads(t, i => ({
    title: `Check ${i}`,
    code: `return await fs.read("data.txt") // ${i}`,
  }));

  assert.equal(result.status, 'step-limit');
  assert.match(result.error ?? '', /repeated run_script 7 times/);
  assert.equal(outputs.length, 7);
  assert.match(outputs[3] ?? '', /Stop repeating this read/);
  assert.equal(outputs.filter(s => s.includes('Stop repeating')).length, 1);
  assert.doesNotMatch(outputs.join(''), /scriptRead/);
});

test('Script Mode lets the same script read successive pages with identical text', async t => {
  const {result, outputs} = await runScriptReads(t, () => ({
    title: 'Next line',
    code: `state.line = (state.line ?? 0) + 1;
           return await fs.read("data.txt", {offset: state.line, limit: 1})`,
  }));

  assert.equal(result.status, 'completed');
  assert.equal(outputs.length, 12);
  assert.doesNotMatch(outputs.join(''), /Stop repeating/);
});

test('Script Mode lets the same script read new content at the same offset', async t => {
  const {result, outputs} = await runScriptReads(
    t,
    () => ({
      title: 'Check status',
      code: 'return await fs.read("data.txt", {limit: 1})',
    }),
    (file, callId) => writeFileSync(file, callId),
  );

  assert.equal(result.status, 'completed');
  assert.equal(outputs.length, 12);
  assert.match(outputs[11] ?? '', /"result":"c10"/);
  assert.doesNotMatch(outputs.join(''), /Stop repeating/);
});

test('Session resets the read-loop streak after an edit and completes normally', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-read-loop-'));
  writeFileSync(path.join(dir, 'app.ts'), 'export const x = 1;\n');

  const model = new MockLanguageModelV4({
    doStream: [
      toolCall('c1', 'read_file', {path: 'app.ts'}),
      toolCall('c2', 'read_file', {path: 'app.ts'}),
      toolCall('c3', 'edit_file', {
        path: 'app.ts',
        old_string: 'x = 1',
        new_string: 'x = 2',
      }),
      toolCall('c4', 'read_file', {path: 'app.ts'}),
      toolCall('c5', 'read_file', {path: 'app.ts'}),
      reply('Updated x to 2.'),
    ],
  });

  const session = new Session({
    model,
    tools: builtinTools,
    policy: 'yolo',
    maxSteps: 50,
    readLoopGuard: {
      warnAfterSteps: 2,
      stopAfterSteps: 3,
      warnAfterRepeats: 2,
      stopAfterRepeats: 3,
    },
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  const result = await session.run('update x');

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Updated x to 2.');
});

test('ReadLoopGuard warns and pauses on repeated identical non-read tool calls and A-B-A-B oscillations', () => {
  const guard = new ReadLoopGuard({
    warnAfterCallRepeats: 2,
    stopAfterCallRepeats: 4,
  });

  const editA = {
    tool: 'edit_file',
    input: {path: 'a.ts', old_string: 'x = 1', new_string: 'x = 2'},
  };

  const editB = {
    tool: 'edit_file',
    input: {path: 'a.ts', old_string: 'x = 2', new_string: 'x = 1'},
  };

  assert.equal(guard.record([editA]).kind, 'ok');
  assert.equal(guard.record([editB]).kind, 'ok');
  assert.equal(guard.record([editA]).kind, 'ok');

  const warn = guard.record([editB]);
  assert.equal(warn.kind, 'warn');
  if (warn.kind === 'warn')
    assert.match(warn.message, /repeated edit_file 3 times/);

  assert.equal(guard.record([editA]).kind, 'ok');

  const stop = guard.record([editB]);
  assert.equal(stop.kind, 'stop');
  if (stop.kind === 'stop')
    assert.match(stop.reason, /repeated edit_file 5 times/);
});

test('ReadLoopGuard warns and pauses on consecutive no-op edits even with varying inputs', () => {
  const guard = new ReadLoopGuard({
    warnAfterCallRepeats: 2,
    stopAfterCallRepeats: 4,
  });

  assert.equal(
    guard.record([
      {
        tool: 'edit_file',
        input: {path: 'a.ts', old_string: 'a', new_string: 'a'},
      },
    ]).kind,
    'ok',
  );

  const warn = guard.record([
    {
      tool: 'edit_file',
      input: {path: 'b.ts', old_string: 'b', new_string: 'b'},
    },
  ]);

  assert.equal(warn.kind, 'warn');
  if (warn.kind === 'warn')
    assert.match(warn.message, /2 consecutive no-op edits/);

  assert.equal(
    guard.record([
      {
        tool: 'edit_file',
        input: {path: 'c.ts', old_string: 'c', new_string: 'c'},
      },
    ]).kind,
    'ok',
  );

  const stop = guard.record([
    {
      tool: 'edit_file',
      input: {path: 'd.ts', old_string: 'd', new_string: 'd'},
    },
  ]);

  assert.equal(stop.kind, 'stop');
  if (stop.kind === 'stop') assert.match(stop.reason, /4 no-op edits in a row/);
});

test('Session fails no-op edit_file calls and pauses if the model keeps repeating them', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-noop-loop-'));
  writeFileSync(path.join(dir, 'app.ts'), 'export const x = 1;\n');

  const noop = {path: 'app.ts', old_string: 'x = 1', new_string: 'x = 1'};
  const model = new MockLanguageModelV4({
    doStream: [
      toolCall('c1', 'edit_file', noop),
      toolCall('c2', 'edit_file', noop),
      toolCall('c3', 'edit_file', noop),
      toolCall('c4', 'edit_file', noop),
      reply('should not be reached'),
    ],
  });

  const session = new Session({
    model,
    tools: builtinTools,
    policy: 'yolo',
    maxSteps: 50,
    readLoopGuard: {
      warnAfterCallRepeats: 2,
      stopAfterCallRepeats: 4,
    },
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  const result = await session.run('fix app.ts');

  assert.equal(result.status, 'step-limit');
  assert.match(result.error ?? '', /^Paused: .*4 no-op edits in a row/);

  const outputs = toolResults(session.history);
  assert.equal(outputs.length, 4);
  assert.match(outputs[0] ?? '', /old_string and new_string are identical/);
  assert.match(
    outputs[1] ?? '',
    /<system_reminder>[\s\S]*2 consecutive no-op edits/,
  );
});

test('ReadLoopGuard uses actual read_file range metadata so 40k-truncated pagination does not false-positive', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 20,
    stopAfterSteps: 30,
    warnAfterRepeats: 2,
    stopAfterRepeats: 3,
  });

  // Without `limit`, the old guard assumed 2000 lines per call and flagged offset=151, 301, 451 as overlapping [1, 2000].
  // With actual `meta.readRange`, each page is disjoint and never triggers a repeat warning.
  for (let page = 0; page < 6; page++) {
    const startLine = page * 150 + 1;
    const endLine = startLine + 149;

    const action = guard.record([
      {
        tool: 'read_file',
        input: {path: 'dense.json', ...(page > 0 ? {offset: startLine} : {})},
        meta: {readRange: {path: 'dense.json', startLine, endLine}},
      },
    ]);

    assert.equal(action.kind, 'ok');
  }
});

test('Session paginating a dense >40k file with read_file does not trigger a false-positive read loop', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-dense-read-'));
  // ~400 chars per line * 400 lines = ~160k chars, so each read_file call truncates at ~100 lines (40k INLINE_CHARS).
  const denseLines = Array.from(
    {length: 400},
    (_, i) => `line-${String(i + 1).padStart(4, '0')}: ${'x'.repeat(380)}`,
  );

  writeFileSync(path.join(dir, 'dense.txt'), denseLines.join('\n'));

  const offsets = [1, 100, 200, 300];
  const model = new MockLanguageModelV4({
    doStream: [
      toolCall('c1', 'read_file', {path: 'dense.txt'}),
      toolCall('c2', 'read_file', {path: 'dense.txt', offset: offsets[1]}),
      toolCall('c3', 'read_file', {path: 'dense.txt', offset: offsets[2]}),
      toolCall('c4', 'read_file', {path: 'dense.txt', offset: offsets[3]}),
      reply('Finished reading dense.txt.'),
    ],
  });

  const session = new Session({
    model,
    tools: builtinTools,
    maxSteps: 20,
    readLoopGuard: {
      warnAfterSteps: 20,
      stopAfterSteps: 30,
      warnAfterRepeats: 2,
      stopAfterRepeats: 3,
    },
    sandbox: new LocalSandbox({root: dir, isolation: 'none'}),
    onEvent: () => {},
  });

  const result = await session.run('read dense.txt');
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Finished reading dense.txt.');
});

test('ReadLoopGuard catches alternating read_file and non-read tool loops, list_files repeats, and reordered keys', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 20,
    stopAfterSteps: 30,
    warnAfterRepeats: 20,
    stopAfterRepeats: 30,
    warnAfterCallRepeats: 2,
    stopAfterCallRepeats: 4,
  });

  // Alternating read_file <-> run_command with reordered argument keys
  const readA = {tool: 'read_file', input: {path: 'a.ts', offset: 1}};
  const readAKeyOrder = {tool: 'read_file', input: {offset: 1, path: 'a.ts'}};
  const cmdB = {tool: 'run_command', input: {command: 'pnpm test', cwd: '.'}};
  const cmdBKeyOrder = {
    tool: 'run_command',
    input: {cwd: '.', command: 'pnpm test'},
  };

  assert.equal(guard.record([readA]).kind, 'ok');
  assert.equal(guard.record([cmdB]).kind, 'ok');
  assert.equal(guard.record([readAKeyOrder]).kind, 'ok');

  const warn = guard.record([cmdBKeyOrder]);
  assert.equal(warn.kind, 'warn');

  assert.equal(guard.record([readA]).kind, 'ok');

  const stop = guard.record([cmdB]);
  assert.equal(stop.kind, 'stop');

  // list_files and read_history identical repeats are also caught by the unified step-signature streak
  const listGuard = new ReadLoopGuard({
    warnAfterSteps: 20,
    stopAfterSteps: 30,
    warnAfterCallRepeats: 2,
    stopAfterCallRepeats: 3,
  });

  assert.equal(
    listGuard.record([{tool: 'list_files', input: {path: 'src'}}]).kind,
    'ok',
  );

  assert.equal(
    listGuard.record([{tool: 'list_files', input: {path: 'src'}}]).kind,
    'ok',
  );

  assert.equal(
    listGuard.record([{tool: 'list_files', input: {path: 'src'}}]).kind,
    'warn',
  );

  assert.equal(
    listGuard.record([{tool: 'list_files', input: {path: 'src'}}]).kind,
    'stop',
  );
});

test('ReadLoopGuard tracks consecutive read-only run_script steps and repeated scriptSteps reads/searches', () => {
  const guard = new ReadLoopGuard({
    warnAfterSteps: 3,
    stopAfterSteps: 5,
    warnAfterRepeats: 2,
    stopAfterRepeats: 3,
    warnAfterCallRepeats: 10,
    stopAfterCallRepeats: 20,
  });

  const roList = (i: number) => ({
    tool: 'run_script',
    input: {title: `list ${i}`, code: `return await fs.list('d${i}')`},
    meta: {
      readOnly: true,
      scriptSteps: [
        {tool: 'list_files', subject: `d${i}`, status: 'ok' as const},
      ],
    },
  });

  assert.equal(guard.record([roList(1)]).kind, 'ok');
  assert.equal(guard.record([roList(2)]).kind, 'ok');
  const warn = guard.record([roList(3)]);
  assert.equal(warn.kind, 'warn');
  if (warn.kind === 'warn') assert.match(warn.message, /3 consecutive steps/);

  // Non-read-only run_script resets the streak
  assert.equal(
    guard.record([
      {
        tool: 'run_script',
        input: {title: 'edit', code: 'await fs.edit("a.ts", "1", "2")'},
        meta: {
          scriptSteps: [{tool: 'edit_file', subject: 'a.ts', status: 'ok'}],
        },
      },
    ]).kind,
    'ok',
  );

  // Repeated searches inside read-only run_script trigger repeat warn/stop
  const roSearch = (i: number) => ({
    tool: 'run_script',
    input: {title: `s${i}`, code: `return await fs.search('needle') // ${i}`},
    meta: {
      readOnly: true,
      scriptSteps: [{tool: 'search', subject: 'needle', status: 'ok' as const}],
    },
  });

  assert.equal(guard.record([roSearch(1)]).kind, 'ok');
  assert.equal(guard.record([roSearch(2)]).kind, 'ok');
  const searchWarn = guard.record([roSearch(3)]);
  assert.equal(searchWarn.kind, 'warn');
  if (searchWarn.kind === 'warn')
    assert.match(searchWarn.message, /same search 3 times/);

  const searchStop = guard.record([roSearch(4)]);
  assert.equal(searchStop.kind, 'stop');
  if (searchStop.kind === 'stop')
    assert.match(searchStop.reason, /same search 4 times/);
});
