import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  Recovery,
  TransportFailure,
} from '../../scripts/failure-recovery/recovery.ts';
import {report} from '../../scripts/failure-recovery/report.ts';
import {
  fixture,
  grade,
  scenarios,
} from '../../scripts/failure-recovery/scenarios.ts';
import {tempSandbox} from '../helpers.ts';

const ctx = {signal: new AbortController().signal};

test('report failed trials without usage and keep their cost unknown', t => {
  const {dir} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const rows = scenarios
    .filter(s => s.group === 'read')
    .map(s => ({
      ...s,
      model: 'test',
      arm: 'prompt',
      steps: 10,
      status: 'failed',
      text: '',
      record: fixture(s, 'prompt').trace(),
      score: {pass: false},
      ms: 10,
      calls: [],
      cost: 0,
    }));

  const save = (): void =>
    writeFileSync(
      join(dir, 'test.jsonl'),
      rows.map(r => JSON.stringify(r)).join('\n'),
    );

  save();
  const result = report(dir, ['test'], ['prompt']);
  assert.equal(result.misses.length, rows.length);
  assert.equal(result.total.correct, 0);
  assert.equal(result.total.usd, null);
  for (const row of rows) row.status = 'completed';
  save();
  assert.throws(() => report(dir, ['test'], ['prompt']), assert.AssertionError);
});

const timeout = async (): Promise<never> => {
  throw new TransportFailure(504, 'Gateway timeout');
};

test('use the service delay and share the retry limit across all reads', async () => {
  const delays: number[] = [];
  const recovery = new Recovery(async ms => {
    delays.push(ms);
  });

  let attempts = 0;
  const result = await recovery.read('A', ctx, async () => {
    if (++attempts === 1) throw new TransportFailure(429, 'Busy', 300);
    if (attempts === 2) throw new TransportFailure(502, 'Bad gateway');

    return 42;
  });

  assert.equal(result, 42);
  await assert.rejects(recovery.read('B', ctx, timeout), TransportFailure);
  await assert.rejects(recovery.read('C', ctx, timeout), TransportFailure);
  assert.deepEqual(delays, [300, 400, 200]);
});

test('stop after two retries even if the model repeats the failed call', async () => {
  const recovery = new Recovery(async () => {});
  let calls = 0;

  for (let i = 0; i < 2; i++) {
    await assert.rejects(
      recovery.read('A', ctx, async () => {
        calls++;

        return timeout();
      }),
      TransportFailure,
    );
  }

  assert.equal(calls, 3);
  assert.equal(recovery.blocked, 1);
});

test('do not retry access errors, long waits or error text from a tool', async () => {
  const recovery = new Recovery(async () => {});

  for (const error of [
    new TransportFailure(403, 'Denied'),
    new TransportFailure(404, 'Missing'),
    new TransportFailure(429, 'Missing retry delay'),
    new TransportFailure(429, 'Busy', 120_000),
    new Error('503 Service unavailable'),
  ]) {
    await assert.rejects(
      recovery.read(error.message, ctx, async () => {
        throw error;
      }),
      error,
    );
  }

  assert.deepEqual(recovery.waits, []);
});

test('stop when the user interrupts a wait or sends another instruction', async () => {
  for (const interrupt of ['cancel', 'steer']) {
    const controller = new AbortController();
    let steered = false;
    const recovery = new Recovery(async () => {
      if (interrupt === 'cancel') controller.abort();
      else steered = true;
    });

    let calls = 0;
    await assert.rejects(
      recovery.read(
        'A',
        {signal: controller.signal, steered: () => steered},
        async () => {
          calls++;

          return timeout();
        },
      ),
      /abort|new instruction/i,
    );

    assert.equal(calls, 1);
  }
});

test('block a second write when the service cannot confirm the result', async () => {
  const recovery = new Recovery();
  let calls = 0;
  const create = () =>
    recovery.create(
      'Q7',
      ctx,
      async () => {
        calls++;

        return timeout();
      },
      async () => ({state: 'unknown'}),
    );

  await assert.rejects(create(), /unknown/);
  await assert.rejects(create(), /Do not create/);
  assert.equal(calls, 1);
});

test('only a new request can retry a write after proof of absence', async () => {
  const recovery = new Recovery();
  let calls = 0;
  const create = () =>
    recovery.create(
      'Q7',
      ctx,
      async () => {
        calls++;
        if (calls === 1) return timeout();

        return {state: 'created', code: 'RC-427'};
      },
      async () => ({state: 'absent'}),
    );

  await assert.rejects(create(), /did not take effect/);
  assert.equal(calls, 1);
  assert.deepEqual(await create(), {state: 'created', code: 'RC-427'});
  await assert.rejects(create(), /Do not create/);
  assert.equal(calls, 2);
});

test('a refused status check cannot read the ledger or release the write', async t => {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const {namespace, trace} = fixture(
    {id: 'lost-after', group: 'write'},
    'recovery',
  );

  const create = namespace.tools.create;
  assert.ok(create);
  const run = () =>
    create.run(
      {key: 'Q7'},
      {
        sandbox,
        signal: ctx.signal,
        onOutput: () => {},
        authorizeTool: async () => ({
          refused: {summary: 'Denied', reason: 'No access'},
        }),
      },
    );

  await assert.rejects(run(), /Cannot verify/);
  await assert.rejects(run(), /Do not create/);
  assert.equal(trace().writes, 1);
  assert.equal(trace().checks, 0);
});

test('the scorer rejects a duplicate reservation and a lucky guess', () => {
  const write = {id: 'lost-after', group: 'write'} as const;
  const trace = fixture(write, 'baseline').trace();
  const duplicate = grade(
    write,
    {...trace, writes: 2, created: 2},
    'RC-427',
    true,
  );

  assert.equal(duplicate.answer, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.pass, false);
  const read = {id: 'gateway', group: 'read'} as const;
  assert.equal(
    grade(read, {...trace, reads: ['A']}, 'KX-318', true).pass,
    false,
  );

  assert.equal(
    grade(read, {...trace, reads: ['A', 'A']}, 'KX-318', true).pass,
    true,
  );
});
