import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {attemptMetrics, changeSize, covered} from '../src/metrics.ts';

test('covered counts overlapping spans once', () => {
  assert.equal(
    covered([
      [0, 10],
      [5, 15],
      [20, 25],
    ]),
    20,
  );

  assert.equal(
    covered([
      [0, 10],
      [2, 3],
    ]),
    10,
  );

  assert.equal(covered([]), 0);
});

test('changeSize splits source and test lines, and counts new files', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    'index 1..2 100644',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,2 +1,3 @@',
    ' keep',
    '-old',
    '+new',
    '+more',
    'diff --git a/test/a.test.ts b/test/a.test.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/test/a.test.ts',
    '@@ -0,0 +1,1 @@',
    '+it()',
  ].join('\n');

  assert.deepEqual(changeSize(patch), {
    files: 2,
    added: 3,
    removed: 1,
    testFiles: 1,
    testAdded: 1,
    testRemoved: 0,
    newFiles: 1,
    deletedFiles: 0,
  });
});

test('attemptMetrics splits wall time into model waits, tools and the rest', () => {
  const call = (startedAt: number, ms: number, status = 200) => ({
    startedAt,
    method: 'POST',
    path: '/anthropic/v1/messages',
    model: 'm',
    status,
    headersMs: 10,
    firstByteMs: 20,
    ms,
  });

  const m = attemptMetrics({
    startedAt: 1000,
    wallMs: 100,
    dir: mkdtempSync(join(tmpdir(), 'metrics-')),
    calls: [call(1000, 30), call(1050, 20), call(1090, 5, 402)],
    lines: [
      {at: 1000, event: {type: 'turn.started'}},
      {
        at: 1030,
        event: {type: 'tool.started', callId: 'a', tool: 'run_script'},
      },
      {
        at: 1031,
        event: {type: 'tool.started', callId: 'a', tool: 'run_script'},
      },
      {
        at: 1045,
        event: {
          type: 'tool.finished',
          callId: 'a',
          ok: true,
          scriptSteps: [{}, {}],
        },
      },
      {at: 1072, event: {type: 'tool.started', callId: 'b', tool: 'shell'}},
      {at: 1080, event: {type: 'tool.finished', callId: 'b', ok: false}},
    ],
  });

  assert.equal(m.llm.calls, 3);
  assert.equal(m.llm.failedCalls, 1);
  assert.equal(m.llm.waitMs, 55);
  assert.equal(m.turns.model, 2);
  assert.equal(m.turns.user, 1);
  assert.equal(m.tools.calls, 2);
  assert.equal(m.tools.failed, 1);
  assert.deepEqual(m.tools.byName, {run_script: 1, shell: 1});
  assert.equal(m.tools.scriptSteps, 2);
  assert.equal(m.tools.busyMs, 22);
  assert.equal(m.otherMs, 23);
});

test("attemptMetrics counts Loop's own calls apart from turns, and lists slow tool calls", () => {
  const dir = mkdtempSync(join(tmpdir(), 'metrics-'));
  const entry = (feature: string, total: number, status = 'ok') =>
    JSON.stringify({
      feature,
      status,
      usage: {input: 10, output: 2},
      cost: {total},
    });

  writeFileSync(
    join(dir, 'calls.jsonl'),
    [
      entry('agent', 0.1),
      entry('agent', 0.1),
      entry('subagent', 0.1),
      entry('memory.observer', 0.5),
      entry('title', 0.01),
      '',
    ].join('\n'),
  );

  const m = attemptMetrics({
    startedAt: 0,
    wallMs: 200_000,
    dir,
    calls: [],
    lines: [
      {
        at: 1000,
        event: {type: 'tool.started', callId: 'a', tool: 'run_script'},
      },
      {
        at: 1001,
        event: {
          type: 'tool.started',
          callId: 'a',
          tool: 'run_script',
          input: {title: 'Full host tests'},
        },
      },
      {at: 91_001, event: {type: 'tool.finished', callId: 'a', ok: true}},
      {at: 92_000, event: {type: 'tool.started', callId: 'b', tool: 'read'}},
      {at: 92_010, event: {type: 'tool.finished', callId: 'b', ok: true}},
      {
        at: 95_000,
        event: {type: 'memory.updated', phase: 'observed', durationMs: 4000},
      },
    ],
  });

  assert.equal(m.turns.model, 3);
  assert.equal(m.background.calls, 2);
  assert.equal(m.background.costUsd, 0.51);
  assert.equal(m.background.observerMs, 4000);
  assert.deepEqual(m.background.byFeature, {'memory.observer': 1, title: 1});
  assert.equal(m.tokens.input, 50);
  assert.deepEqual(m.tools.slow, [
    {tool: 'run_script', title: 'Full host tests', ms: 90_000},
  ]);
});
