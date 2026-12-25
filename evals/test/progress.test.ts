import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as sleep} from 'node:timers/promises';

import {
  endedRunIds,
  Progress,
  type RunProgress,
  runState,
} from '../src/progress.ts';

const run = {
  label: 'x',
  agent: 'loop',
  startedAt: 0,
  finishedAt: null,
  updatedAt: 0,
  attempts: [],
};

test('a run whose process is gone is stopped, however recent; a quiet one still going is running', () => {
  const dead = spawnSync(process.execPath, ['-e', '']).pid;

  assert.equal(runState({...run, updatedAt: Date.now(), pid: dead}), 'stopped');
  assert.equal(runState({...run, pid: process.pid}), 'running');
  assert.equal(runState({...run, finishedAt: 1, pid: dead}), 'finished');
});

test('only runs that have ended are offered for clean-up', () => {
  const root = mkdtempSync(join(tmpdir(), 'evals-runs-'));
  const dead = spawnSync(process.execPath, ['-e', '']).pid;

  const save = (runId: string, patch: Partial<RunProgress>) => {
    mkdirSync(join(root, runId));
    writeFileSync(
      join(root, runId, 'progress.json'),
      JSON.stringify({...run, runId, ...patch}),
    );
  };

  save('going', {pid: process.pid});
  save('killed', {pid: dead});
  save('finished', {pid: process.pid, finishedAt: 1});
  mkdirSync(join(root, 'no-progress'));

  assert.deepEqual(endedRunIds(root).sort(), ['finished', 'killed']);
});

test('stopping writes the state at once, and attempts still unwinding do not change it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'evals-progress-'));
  const read = () =>
    JSON.parse(readFileSync(join(dir, 'progress.json'), 'utf8')) as RunProgress;

  const p = new Progress(
    dir,
    {label: 'x', runId: 'x-1', agent: 'nop', startedAt: 1},
    [{name: 'a', caseId: 'a', model: 'm', attempt: 1}],
  );

  p.phase('a', 'setup');
  p.stop();
  const stopped = read();
  assert.equal(runState(stopped), 'stopped');
  assert.equal(stopped.attempts[0]?.phase, 'setup');

  p.update('a', {phase: 'done', verdict: 'error'});
  await sleep(600);
  assert.deepEqual(read(), stopped);
});
