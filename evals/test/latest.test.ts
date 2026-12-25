import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {latestResults} from '../src/latest.ts';

function save(root: string, label: string, at: number, r: object, n = 1) {
  const dir = join(root, label, 'attempts');
  mkdirSync(dir, {recursive: true});
  const file = join(dir, `${n}-${Object.values(r).slice(0, 3).join('.')}.json`);
  writeFileSync(file, JSON.stringify(r));
  utimesSync(file, at, at);
}

test('each cell is the newest run with a verdict, and medians its attempts', () => {
  const root = mkdtempSync(join(tmpdir(), 'evals-latest-'));

  try {
    const a = {caseId: 'c1', model: 'm1', agent: 'loop', fingerprint: 'new'};
    save(root, 'old', 100, {
      ...a,
      fingerprint: 'was',
      pass: false,
      durationMs: 1,
    });

    save(root, 'mid', 200, {...a, pass: true, durationMs: 10, costUsd: 1}, 1);
    save(root, 'mid', 201, {...a, pass: false, durationMs: 30, costUsd: 3}, 2);
    save(root, 'broken', 300, {...a, pass: false, error: 'provider: 402'});
    save(root, 'check', 300, {
      ...a,
      model: 'oracle',
      agent: 'oracle',
      pass: true,
    });

    save(root, 'check', 300, {...a, model: 'nop', agent: 'nop', pass: false});

    const got = latestResults(root, new Map([['c1', 'new']]), ['m1', 'm2']);
    assert.equal(got.cells.length, 1);
    const cell = got.cells[0]!;
    assert.equal(cell.label, 'mid');
    assert.deepEqual([cell.passes, cell.attempts, cell.errors], [1, 2, 0]);
    assert.deepEqual([cell.ms, cell.costUsd, cell.turns], [20, 2, null]);
    assert.equal(cell.outdated, false);
    assert.deepEqual(got.cases, [
      {id: 'c1', oracle: 'pass', nop: 'fail', referenceLines: null},
    ]);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});

test('a cell whose only runs errored says so, without numbers', () => {
  const root = mkdtempSync(join(tmpdir(), 'evals-latest-'));

  try {
    save(root, 'x', 100, {
      caseId: 'c1',
      model: 'm1',
      agent: 'loop',
      fingerprint: 'was',
      pass: false,
      error: 'provider: 402',
      durationMs: 0,
    });

    const cell = latestResults(root, new Map([['c1', 'new']]), ['m1'])
      .cells[0]!;

    assert.deepEqual([cell.errors, cell.passes, cell.ms], [1, 0, null]);
    assert.equal(cell.outdated, true);
  } finally {
    rmSync(root, {recursive: true, force: true});
  }
});
