import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  modActionNeeds,
  modActionSaid,
  modActionWords,
} from '../src/host-api/voice-mods.ts';

test('names in code are read as words', () => {
  assert.equal(modActionWords('riskChecked'), 'risk checked');
  assert.equal(modActionWords('save_pin'), 'save pin');
  assert.equal(modActionWords('fetchURLNow'), 'fetch url now');
});

test('what a mod removes is for the user, what others see waits for a yes, the rest runs', () => {
  for (const name of ['remove', 'deletePin', 'clear_all', 'Reset board']) {
    assert.equal(modActionNeeds(name), 'user', name);
  }

  for (const name of ['mergePr', 'trigger_deploy', 'sendReport', 'publish']) {
    assert.equal(modActionNeeds(name), 'ask', name);
  }

  for (const name of ['refresh', 'save_pin', 'board', 'hold', 'riskChecked']) {
    assert.equal(modActionNeeds(name), null, name);
  }
});

test('one action that covers several goes by what the input says to do', () => {
  assert.equal(modActionNeeds('manage_pr', {action: 'merge'}), 'ask');
  assert.equal(modActionNeeds('manage_pr', {action: 'delete'}), 'user');
  assert.equal(modActionNeeds('update_pr', {state: 'closed'}), 'ask');
  assert.equal(modActionNeeds('manage_pr', {action: 'label'}), null);
  // Text someone dictated is not an instruction.
  assert.equal(modActionNeeds('add_note', {text: 'delete this later'}), null);
});

test('the question before an action says what it is given', () => {
  assert.equal(
    modActionSaid('PR board', 'mergePr', {number: 12, repo: 'werk', x: null}),
    'PR board: merge pr (number 12, repo werk)',
  );

  assert.equal(
    modActionSaid('Deploys', 'trigger_deploy'),
    'Deploys: trigger deploy',
  );

  assert.ok(modActionSaid('A', 'send', {text: 'x'.repeat(900)}).length <= 300);
});

test('looking at comments or releases is not commenting or releasing', () => {
  assert.equal(modActionNeeds('listComments'), null);
  assert.equal(modActionNeeds('get_release'), null);
  assert.equal(modActionNeeds('get_pr', {action: 'merge'}), 'ask');
  assert.equal(modActionNeeds('findAndDelete'), 'user');
});
