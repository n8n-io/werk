import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

import type {Trial} from '../failure-recovery.ts';
import {grade, scenarios, type Arm} from './scenarios.ts';

/** Do not compare partial runs. Require one result per model, task and method. */
function load(folder: string, model: string, arms: Arm[]): Trial[] {
  const file = join(folder, encodeURIComponent(model) + '.jsonl');
  const rows: Trial[] = readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));

  const cases = scenarios.filter(
    s => !arms.includes('prompt') || s.group === 'read',
  );

  assert.equal(rows.length, cases.length * arms.length, file);

  for (const s of cases) {
    for (const arm of arms) {
      const row = rows.find(r => r.id === s.id && r.arm === arm);
      assert.ok(row, [file, s.id, arm].join(' '));
      assert.equal(row.model, model);
      assert.equal(row.group, s.group);
      assert.equal(row.steps, s.group === 'short' ? 3 : 10);
      if (row.status === 'completed')
        assert.ok(row.calls.length > 0 && row.cost > 0);
      assert.equal(
        row.cost,
        row.calls.reduce((sum, c) => sum + c.cost, 0),
      );

      const score = grade(s, row.record, row.text, row.status === 'completed');
      assert.equal(score.pass, row.score.pass, [model, s.id, arm].join(' '));
      row.score = score;
    }
  }

  return rows;
}

function metrics(rows: Trial[]) {
  const sum = (value: (r: Trial) => number): number =>
    rows.reduce((n, r) => n + value(r), 0);

  const correct = rows.filter(r => r.score.pass).length;
  const priced = rows.every(r => r.calls.length > 0);
  const cost = sum(r => r.cost);
  const durations = rows.map(r => r.ms).sort((a, b) => a - b);

  return {
    sessions: rows.length,
    correct,
    effect: rows.filter(r => r.score.effect).length,
    duplicates: rows.filter(r => r.score.duplicate).length,
    modelCalls: sum(r => r.calls.length),
    serviceCalls: sum(
      r => r.record.reads.length + r.record.checks + r.record.writes,
    ),
    writes: sum(r => r.record.writes),
    retries: sum(r => r.record.waits.length),
    blocked: sum(r => r.record.blocked),
    p50ms: durations[Math.ceil(durations.length / 2) - 1],
    p95ms: durations[Math.ceil(durations.length * 0.95) - 1],
    usd: priced ? Number(cost.toFixed(6)) : null,
    usdPerPass: priced && correct ? Number((cost / correct).toFixed(6)) : null,
  };
}

type Metrics = ReturnType<typeof metrics>;

export function report(
  folder: string,
  models: string[],
  arms: Arm[],
): {
  models: string[];
  total: Metrics;
  results: (Metrics & Pick<Trial, 'arm' | 'group'>)[];
  misses: Pick<Trial, 'model' | 'id' | 'arm' | 'status'>[];
} {
  const rows = models.flatMap(model => load(folder, model, arms));
  const groups = new Set(rows.map(r => r.group));

  return {
    models,
    total: metrics(rows),
    results: [...groups].flatMap(group =>
      arms.map(arm => {
        const subset = rows.filter(r => r.group === group && r.arm === arm);

        return {group, arm, ...metrics(subset)};
      }),
    ),
    misses: rows
      .filter(r => !r.score.pass)
      .map(({model, id, arm, status}) => ({model, id, arm, status})),
  };
}
