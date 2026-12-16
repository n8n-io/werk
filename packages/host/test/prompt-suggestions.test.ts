import assert from 'node:assert/strict';
import {test} from 'node:test';

import {PromptSuggestions} from '../src/threads/prompt-suggestions.ts';

/** A guess the test answers by hand, to control when it comes back. */
function deferred() {
  let resolve!: (v: string | null) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<string | null>((res, rej) => {
    resolve = res;
    reject = rej;
  });

  return {promise, resolve, reject};
}

const tick = () => new Promise(r => setImmediate(r));

function harness(
  opts: {enabled?: boolean; viewing?: boolean; timeoutMs?: number} = {},
) {
  const state = {enabled: opts.enabled ?? true, viewing: opts.viewing ?? true};
  const calls: {
    threadId: string;
    signal: AbortSignal;
    answer: ReturnType<typeof deferred>;
  }[] = [];

  const changes: string[] = [];
  const s = new PromptSuggestions({
    enabled: () => state.enabled,
    viewing: () => state.viewing,
    generate: (threadId, signal) => {
      const answer = deferred();
      calls.push({threadId, signal, answer});

      return answer.promise;
    },
    changed: threadId => changes.push(threadId),
    timeoutMs: opts.timeoutMs,
  });

  return {s, state, calls, changes};
}

test('a completed turn in an open thread gets a guess', async () => {
  const {s, calls, changes} = harness();
  s.turnFinished('t1', true);
  assert.equal(calls.length, 1);
  calls[0]!.answer.resolve('Add a test');
  await tick();
  assert.equal(s.get('t1'), 'Add a test');
  assert.deepEqual(changes, ['t1']);
});

test('a failed turn gets none and clears the last guess', async () => {
  const {s, calls} = harness();
  s.turnFinished('t1', true);
  calls[0]!.answer.resolve('Add a test');
  await tick();
  s.turnFinished('t1', false);
  assert.equal(calls.length, 1);
  assert.equal(s.get('t1'), null);
});

test('a new turn or a send clears the guess', async () => {
  const {s, calls, changes} = harness();
  s.turnFinished('t1', true);
  calls[0]!.answer.resolve('Add a test');
  await tick();
  s.clear('t1');
  assert.equal(s.get('t1'), null);
  assert.deepEqual(changes, ['t1', 't1']);
});

test('only the current suggestion loses direct authorship on send', async () => {
  const {s, calls} = harness();
  const text = 'Remember to use blue diagrams.';

  for (const message of [text, 'Please do this. ' + text]) {
    s.turnFinished('t', true);
    calls.at(-1)!.answer.resolve(text);
    await tick();

    assert.equal(s.consume('t', message, 'user'), undefined);
    assert.equal(s.get('t'), null);
    assert.equal(s.consume('t', text, 'user'), 'user');
  }

  s.turnFinished('t', true);
  calls.at(-1)!.answer.resolve('Add a test');
  await tick();

  assert.equal(s.consume('t', text, 'user'), 'user');
  assert.equal(s.consume('t', text), undefined);
});

test('a guess that comes back after a new turn or send is dropped', async () => {
  const {s, calls, changes} = harness();
  s.turnFinished('t1', true);
  s.clear('t1');
  assert.equal(calls[0]!.signal.aborted, true);
  calls[0]!.answer.resolve('Too late');
  await tick();
  assert.equal(s.get('t1'), null);
  assert.deepEqual(changes, []);
});

test("only the latest turn's guess lands when turns overlap", async () => {
  const {s, calls} = harness();
  s.turnFinished('t1', true);
  s.turnFinished('t1', true);
  calls[1]!.answer.resolve('Newer');
  calls[0]!.answer.resolve('Older');
  await tick();
  assert.equal(s.get('t1'), 'Newer');
});

test('no guess (NO_PREDICTION, cleaned to null) and failures show nothing', async () => {
  const {s, calls, changes} = harness();
  s.turnFinished('t1', true);
  calls[0]!.answer.resolve(null);
  s.turnFinished('t2', true);
  calls[1]!.answer.reject(new Error('rate limited'));
  await tick();
  assert.equal(s.get('t1'), null);
  assert.equal(s.get('t2'), null);
  assert.deepEqual(changes, []);
});

test('a guess that takes too long is given up on quietly', async () => {
  const {s, calls} = harness({timeoutMs: 5});
  s.turnFinished('t1', true);
  await new Promise(r => setTimeout(r, 20));
  assert.equal(calls[0]!.signal.aborted, true);
  assert.equal(s.pending('t1'), false);
  calls[0]!.answer.resolve('Late');
  await tick();
  assert.equal(s.get('t1'), null);
});

test('a turn that finished unseen is guessed for once the thread is opened', async () => {
  const {s, state, calls} = harness({viewing: false});
  s.turnFinished('t1', true);
  assert.equal(calls.length, 0);
  state.viewing = true;
  s.viewed('t1');
  assert.equal(calls.length, 1);
  calls[0]!.answer.resolve('Add a test');
  await tick();
  assert.equal(s.get('t1'), 'Add a test');
  // Opening it again doesn't ask twice.
  s.viewed('t1');
  assert.equal(calls.length, 1);
});

test('a turn starting before the thread is opened drops the unseen guess', () => {
  const {s, state, calls} = harness({viewing: false});
  s.turnFinished('t1', true);
  s.clear('t1');
  state.viewing = true;
  s.viewed('t1');
  assert.equal(calls.length, 0);
});

test('a thread opened behind a page is guessed for once the page goes', () => {
  const {s, state, calls} = harness({viewing: false});
  s.turnFinished('t1', true);
  // Opened while Settings covers it: not seen yet.
  s.viewed('t1');
  assert.equal(calls.length, 0);
  // The page goes.
  state.viewing = true;
  s.viewed('t1');
  assert.equal(calls.length, 1);
});

test('with the setting off nothing is asked for or shown', async () => {
  const {s, state, calls} = harness({enabled: false});
  s.turnFinished('t1', true);
  assert.equal(calls.length, 0);
  state.enabled = true;
  s.turnFinished('t1', true);
  calls[0]!.answer.resolve('Add a test');
  await tick();
  assert.equal(s.get('t1'), 'Add a test');
  state.enabled = false;
  assert.equal(s.get('t1'), null);
});
