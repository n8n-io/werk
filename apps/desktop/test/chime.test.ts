import assert from 'node:assert/strict';
import {it} from 'node:test';

import {playChime} from '../src/renderer/src/lib/chime';
import {setFinishChime} from '../src/renderer/src/lib/finish-chime';

it('stays silent across threads and bots when the finish chime setting is off', () => {
  setFinishChime(false);

  try {
    assert.equal(playChime('thread'), false);
    assert.equal(playChime('error'), false);
    assert.equal(playChime('bot'), false);
    assert.equal(playChime('bot-error'), false);
  } finally {
    setFinishChime(true);
  }
});

it('says whether it played, so a chime too soon after another names no thread', () => {
  setFinishChime(true);
  assert.equal(playChime('error'), true);
  assert.equal(playChime('thread'), false);
});
