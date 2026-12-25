import assert from 'node:assert/strict';
import {appendFileSync, mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {streamedCost} from '../src/live-cost.ts';

const step = (type: string, cost: number) =>
  JSON.stringify({type, step: {cost}}) + '\n';

test('spend so far grows as calls finish, and a half-written line waits for its end', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'cost-')), 'stream.jsonl');
  assert.equal(streamedCost(file), undefined);

  writeFileSync(file, step('context.updated', 0.25));
  assert.equal(streamedCost(file), 0.25);
  assert.equal(streamedCost(file), 0.25);

  const next = step('agent.step', 0.5);
  appendFileSync(file, next.slice(0, 20));
  assert.equal(streamedCost(file), 0.25);
  appendFileSync(file, next.slice(20));
  assert.equal(streamedCost(file), 0.75);

  // Only a model call's own cost counts, not other events that mention one.
  appendFileSync(file, '{"type":"tool.output","text":"\\"cost\\"","cost":9}\n');
  assert.equal(streamedCost(file), 0.75);

  writeFileSync(file, step('memory.updated', 0.125));
  assert.equal(streamedCost(file), 0.125);
});
