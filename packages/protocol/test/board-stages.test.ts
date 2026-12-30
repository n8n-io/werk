import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  BoardStage,
  DEFAULT_BOARD_STAGES,
  stageSummary,
} from '../src/host-api/board.ts';

const FIRST_SENTENCE = /^.*?[.!?](?=\s)/;

test('every preset stage says what happens in it, in a line people could have written', () => {
  for (const stage of DEFAULT_BOARD_STAGES) {
    const summary = stageSummary(stage);
    assert.notEqual(summary, FIRST_SENTENCE.exec(stage.prompt)?.[0]);
    assert.ok(BoardStage.safeParse({...stage, summary}).success);
    // Kept out of what is saved, so it goes when the instructions change.
    assert.equal(stage.summary, undefined);
  }
});

test('a stage without a summary is described by what it is told to do', () => {
  const [prepare] = DEFAULT_BOARD_STAGES;

  assert.equal(
    stageSummary({...prepare!, prompt: 'Read the ticket. Then ask about it.'}),
    'Read the ticket.',
  );

  assert.equal(
    stageSummary({id: 'x', prompt: 'One line\nAnother'}),
    'One line',
  );

  assert.equal(stageSummary({id: 'x', prompt: ''}), '');
});

test('what someone wrote about a stage stays, whatever its instructions say', () => {
  const [prepare] = DEFAULT_BOARD_STAGES;
  assert.equal(stageSummary({...prepare!, summary: 'Mine.'}), 'Mine.');
  assert.equal(
    stageSummary({id: 'x', prompt: 'Do it.', summary: 'Does it.'}),
    'Does it.',
  );
});
