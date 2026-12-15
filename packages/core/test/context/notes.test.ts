import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  contextWindowNotes,
  memoryNotes,
  NoteLedger,
  stepBudgetNotes,
  toldIn,
  withTold,
} from '../../src/intelligence/context/notes.ts';

test('the ledger tells each source its last key, records the new ones, and keeps the sources in order', async () => {
  let tokens = 85;
  const ledger = new NoteLedger([
    contextWindowNotes(() => ({tokens, window: 100})),
    stepBudgetNotes(10),
  ]);

  const first = await ledger.collect('step', {}, 4);
  assert.deepEqual(first.told, {'context-window': '0.8', 'step-budget': '5'});
  assert.match(first.notes[0]!, /^The conversation now takes 85% /);
  assert.match(first.notes[1]!, /^Only 5 model calls are left/);

  // The same share again isn't told; a higher threshold is.
  assert.deepEqual((await ledger.collect('step', first.told, 6)).notes, []);
  tokens = 96;
  const nearly = await ledger.collect('turn', first.told);
  assert.equal(nearly.told['context-window'], '0.95');
  assert.match(nearly.notes[0]!, /nearly full\. Wrap up now/);
});

test("what's been told is read back from the newest message that records it", () => {
  const user = {role: 'user' as const, content: 'hi'};
  const history = [
    withTold(user, {a: '1'}),
    user,
    withTold(user, {a: '2'}),
    user,
  ];

  assert.deepEqual(toldIn(history), {a: '2'});
  assert.deepEqual(toldIn([user]), {});
});

test('short turns reserve the last model call for an evidence-based reply', async () => {
  const ledger = new NoteLedger([stepBudgetNotes(5)]);
  const warnings = [];

  for (let step = 0; step < 5; step++) {
    const {notes} = await ledger.collect('step', {}, step);
    if (notes.length) warnings.push({step, notes});
  }

  assert.equal(warnings.length, 1);
  assert.equal(warnings[0]?.step, 3);
  assert.match(warnings[0]?.notes[0] ?? '', /last model call/);
  assert.match(warnings[0]?.notes[0] ?? '', /could not verify/);
});

test('the memory notes read exactly as before', () => {
  const notes = memoryNotes(
    {observations: 'obs', currentTask: 'task', tokens: 1} as never,
    ['a.ts'],
    false,
  );

  assert.deepEqual(notes, [
    'The following observations block contains your memory of earlier parts of this current conversation. Everything recorded here (including file paths, ids and tool results) came from this conversation and is available for you to reuse.',
    '<observations>\nobs\n</observations>',
    "When observations conflict, the newer one supersedes the older. What the user said is authoritative; what you only proposed isn't a fact unless the user adopted it; what you did (edited a file, ran a command) is a record of what happened. Call read_history to see a turn or tool result in full when you need details the observations left out.",
    '<current-task>\ntask\n</current-task>',
    'These files changed since the observations were written; read them again before relying on what the observations say about them: a.ts',
    "Continue naturally with the conversation and respond to the latest message, which takes priority. Don't mention memory, observations or missing messages.",
  ]);
});
