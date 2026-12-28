/**
 * Offline benchmark of one decoded model tool-call batch through the real core ToolRunner.
 * Run from the repo root: pnpm --filter @n8n-werk/core exec node --import tsx scripts/native-read-tools-bench.ts [samples]
 * Requires ripgrep on PATH. No model requests, session persistence, or fixture setup in the timer.
 */
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

import type {CoreEventInput} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import type {ToolResultPart} from 'ai';

import {nativeReadTools} from '../src/control/capabilities/tools/registry.ts';
import {runScriptTool} from '../src/control/capabilities/tools/run-script.ts';
import {ToolRunner, type PendingCall} from '../src/control/loop/tool-runner.ts';
import {ApprovalFlow} from '../src/control/policy/approval-flow.ts';
import {LIST_FILES, READ_FILE, SEARCH} from '../src/shared/tool-names.ts';

const withoutDotPrefix = (value: string) => value.replace(/^\.[/\\]/, '');

const operations = [
  {
    tool: READ_FILE,
    input: {path: 'notes.txt', offset: 2, limit: 2},
    js: 'fs.read("notes.txt", {offset: 2, limit: 2, lineNumbers: true})',
    expected: '2|café\n3|end',
    native: (text: string) => text,
    script: (value: string) => value,
  },
  {
    tool: SEARCH,
    input: {pattern: 'marker', path: '.', glob: '*.ts', literal: true},
    js: 'fs.search("marker", ".", {glob: "*.ts", literal: true})',
    expected: ['alpha.ts:2:// marker one', 'beta.ts:1:// marker two'],
    native: (text: string) => text.split('\n').map(withoutDotPrefix).sort(),
    script: (matches: Array<{path: string; line: number; text: string}>) =>
      matches
        .map(m => withoutDotPrefix(m.path) + ':' + m.line + ':' + m.text)
        .sort(),
  },
  {
    tool: LIST_FILES,
    input: {path: 'config', glob: '*.json'},
    js: 'fs.list("config", "*.json")',
    expected: ['config/a.json', 'config/b.json'],
    native: (text: string) => text.split('\n').map(file => 'config/' + file),
    script: (files: string[]) => files,
  },
] as const;

type Operation = (typeof operations)[number];
type Mode = 'native' | 'script';

function callsFor(ops: readonly Operation[], mode: Mode): PendingCall[] {
  if (mode === 'native') {
    return ops.map(({tool, input}) => ({
      toolCallId: tool,
      toolName: tool,
      input,
    }));
  }

  const expressions = ops.map(op => op.js);
  const code =
    ops.length === 1
      ? 'return await ' + expressions[0] + ';'
      : 'return await Promise.all([\n  ' + expressions.join(',\n  ') + ',\n]);';

  return [
    {
      toolCallId: 'script',
      toolName: 'run_script',
      input: {title: ops.map(op => op.tool).join(' + '), code},
    },
  ];
}

function verify(
  ops: readonly Operation[],
  mode: Mode,
  parts: ToolResultPart[],
  events: CoreEventInput[],
) {
  const finished = events.filter(e => e.type === 'tool.finished');
  const count = mode === 'native' ? ops.length : 1;
  assert.equal(finished.length, count);
  assert.equal(parts.length, count);
  for (const event of finished)
    assert.ok(event.ok && !event.denied, event.output ?? event.summary);

  const text = (id: string) => {
    const output = parts.find(part => part.toolCallId === id)?.output;
    assert.ok(output?.type === 'text', 'Missing text result: ' + id);

    return output.value;
  };

  if (mode === 'native') {
    return ops.map(op => op.native(text(op.tool)));
  }

  const result = JSON.parse(text('script'));
  assert.equal(result.meta.calls, ops.length);
  assert.ok(
    !result.timedOut &&
      !result.meta.truncated &&
      !result.failedEdits &&
      !result.logs,
  );

  assert.deepEqual(
    finished[0]?.scriptSteps?.map(step => [step.tool, step.status]),
    ops.map(op => [op.tool, 'ok']),
  );

  const values = ops.length === 1 ? [result.result] : result.result;
  assert.equal(values.length, ops.length);

  return ops.map((op, i) => op.script(values[i]));
}

const samples = Number(process.argv[2] ?? 80);
assert.ok(
  Number.isSafeInteger(samples) && samples >= 1,
  'samples must be a positive integer',
);

const warmups = 10;
const root = await mkdtemp(path.join(tmpdir(), 'werk-read-bench-'));

try {
  await mkdir(path.join(root, 'config'));
  await Promise.all(
    Object.entries({
      'notes.txt': 'start\ncafé\nend\n',
      'alpha.ts': 'export {};\n// marker one\n',
      'beta.ts': '// marker two\n',
      'config/a.json': '{}\n',
      'config/b.json': '{}\n',
      'config/ignored.txt': 'not listed\n',
    }).map(([file, text]) => writeFile(path.join(root, file), text)),
  );

  let events: CoreEventInput[] = [];
  const emit = (event: CoreEventInput) => events.push(event);
  const opts = {
    sandbox: new LocalSandbox({root, isolation: 'none'}),
    policy: 'yolo',
  } as const;

  const approvals = new ApprovalFlow({opts, emit, signal: () => undefined});
  const tools = {
    ...nativeReadTools,
    run_script: runScriptTool(),
  };

  const runner = new ToolRunner({
    id: 'native-read-tools-bench',
    opts,
    approvals,
    emit,
    tools: () => tools,
    jobs: () => undefined,
    steered: () => false,
    checkpoint: () => {},
    spawn: () => {
      throw new Error('Unexpected subagent');
    },
  });

  const signal = new AbortController().signal;
  const rows = [];

  for (const ops of [...operations.map(op => [op]), operations]) {
    const workload = ops.length === 1 ? ops[0]?.tool : 'parallel batch';
    const calls = {
      native: callsFor(ops, 'native'),
      script: callsFor(ops, 'script'),
    };

    const times = {native: [] as number[], script: [] as number[]};

    for (let i = -warmups; i < samples; i++) {
      const order: Mode[] =
        i % 2 === 0 ? ['native', 'script'] : ['script', 'native'];

      for (const mode of order) {
        events = [];
        const parts: ToolResultPart[] = [];
        const usage = {inputTokens: 0, outputTokens: 0};
        const started = performance.now();
        await runner.runTools(calls[mode], signal, usage, parts);
        const elapsed = performance.now() - started;
        assert.deepEqual(
          verify(ops, mode, parts, events),
          ops.map(op => op.expected),
          workload + ' / ' + mode,
        );

        if (i >= 0) times[mode].push(elapsed);
      }
    }

    for (const mode of ['native', 'script'] as const) {
      const sorted = times[mode].sort((a, b) => a - b);
      const middle = Math.floor(samples / 2);
      const lower = sorted[Math.floor((samples - 1) / 2)];
      const upper = sorted[middle];
      const p95 = sorted[Math.ceil(0.95 * samples) - 1];
      assert.ok(
        lower !== undefined && upper !== undefined && p95 !== undefined,
      );

      const median = (lower + upper) / 2;

      rows.push({
        workload,
        mode,
        calls: calls[mode].length,
        'arg bytes': calls[mode].reduce(
          (sum, call) => sum + Buffer.byteLength(JSON.stringify(call.input)),
          0,
        ),
        'median ms': median.toFixed(3),
        'p95 ms': p95.toFixed(3),
      });
    }
  }

  console.log(
    'Semantic parity and successful tool results verified on every run.',
  );

  console.log(
    `${process.version} ${process.platform}/${process.arch} | ${samples} measured + ${warmups} warmup pairs per workload`,
  );

  const schemas = Object.entries(nativeReadTools).map(([name, {spec}]) => ({
    name,
    description: spec.description,
    schema: spec.jsonSchema,
  }));

  console.log(
    'Additional native tool definitions (JSON bytes before provider formatting):',
    Buffer.byteLength(JSON.stringify(schemas)),
  );

  console.table(rows);
} finally {
  await rm(root, {recursive: true, force: true});
}
