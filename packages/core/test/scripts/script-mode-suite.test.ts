import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import test from 'node:test';

import {
  ALL_CASES,
  classifyScriptError,
  selectCases,
} from '../../scripts/script-mode-suite/runner.ts';
import type {ScriptModeTelemetry} from '../../scripts/script-mode-suite/types.ts';

function emptyTelemetry(): ScriptModeTelemetry {
  return {
    steps: 0,
    toolCalls: 0,
    toolCallsByName: {},
    runScriptCalls: 0,
    batchedScriptCalls: 0,
    singleOpScriptCalls: 0,
    shForFsCalls: 0,
    filesParamCalls: 0,
    backgroundCalls: 0,
    stateUsedCalls: 0,
    stateLastUsedCalls: 0,
    readImageCalls: 0,
    historyCalls: 0,
    runtimeErrors: 0,
    errorKinds: {},
    failedEdits: 0,
    spilledOutputs: 0,
    memoryPauses: 0,
    redundantFileReads: 0,
    totalOutputBytes: 0,
    compactionsObserved: 0,
    compactionsResumed: 0,
    compactionsReflected: 0,
    compactionsFailed: 0,
  };
}

test('script-mode-suite exposes 12 unique cases (4 large, 4 medium, 4 small)', () => {
  assert.equal(ALL_CASES.length, 12);
  assert.equal(selectCases({tier: 'large'}).length, 4);
  assert.equal(selectCases({tier: 'medium'}).length, 4);
  assert.equal(selectCases({tier: 'small'}).length, 4);

  const ids = new Set(ALL_CASES.map(c => c.id));
  assert.equal(ids.size, 12);

  assert.equal(selectCases({caseIds: ['L1', 'S4']}).length, 2);
});

test('classifyScriptError classifies all observed sandbox and runtime failure modes', () => {
  assert.equal(
    classifyScriptError('ReferenceError: fetch is not defined'),
    'fetch',
  );

  assert.equal(
    classifyScriptError('ReferenceError: process is not defined'),
    'process',
  );

  assert.equal(
    classifyScriptError('A dynamic import callback was not specified'),
    'require',
  );

  assert.equal(
    classifyScriptError('SyntaxError: Missing } in template expression'),
    'syntax',
  );

  assert.equal(
    classifyScriptError('ENOENT: no such file or directory'),
    'enoent',
  );

  assert.equal(classifyScriptError('{"timedOut":true}'), 'timeout');
  assert.equal(
    classifyScriptError('Unknown namespace "display"'),
    'unknownNamespace',
  );

  assert.equal(classifyScriptError('run_script aborted'), 'aborted');
});

test('every case setup, grade, and cleanup succeeds cleanly without leaks', async () => {
  for (const def of ALL_CASES) {
    const setup = await def.setup();

    try {
      assert.ok(
        existsSync(setup.workspaceDir),
        `${def.id}: workspaceDir should exist`,
      );

      assert.ok(setup.turns.length >= 1, `${def.id}: must have >=1 turn`);
      assert.ok(
        setup.contextWindow >= 15_000,
        `${def.id}: contextWindow must be positive`,
      );

      const grade = await setup.grade({
        workspaceDir: setup.workspaceDir,
        replies: setup.turns.map(() => ''),
        telemetry: emptyTelemetry(),
        mcpCallsByTurn: setup.turns.map(() => 0),
      });

      assert.ok(grade.total >= 3, `${def.id}: must have >=3 grading checks`);
      assert.ok(
        grade.score >= 0 && grade.score <= 100,
        `${def.id}: score out of range`,
      );
    } finally {
      await setup.cleanup?.();
    }

    assert.equal(
      existsSync(setup.workspaceDir),
      false,
      `${def.id}: cleanup should remove workspaceDir`,
    );
  }
});
