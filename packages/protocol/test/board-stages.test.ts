import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  BoardStage,
  DEFAULT_BOARD_STAGES,
  stageSummary,
} from '../src/host-api/board.ts';

test('every preset stage says what happens in it, in a line that can be saved', () => {
  for (const stage of DEFAULT_BOARD_STAGES) {
    assert.ok(stage.summary);
    assert.ok(BoardStage.safeParse(stage).success);
  }
});

test('a stage without a summary is described by what it is told to do', () => {
  const [prepare] = DEFAULT_BOARD_STAGES;
  // A board saved before stages had summaries.
  const saved = {id: prepare!.id, prompt: prepare!.prompt};
  assert.equal(stageSummary(saved), prepare!.summary);

  // Once its instructions are the user's own, the preset's line may no longer hold.
  assert.equal(
    stageSummary({...saved, prompt: 'Read the ticket. Then ask about it.'}),
    'Read the ticket.',
  );

  assert.equal(
    stageSummary({id: 'x', prompt: 'One line\nAnother'}),
    'One line',
  );

  assert.equal(stageSummary({id: 'x', prompt: ''}), '');
  assert.equal(
    stageSummary({id: 'x', prompt: 'Do it.', summary: 'Does it.'}),
    'Does it.',
  );
});
