import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  agentAsk,
  browsingNow,
  waitsOnUser,
} from '../src/renderer/src/features/browser/agent-ask.ts';
import type {Item} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

const user: Item = {
  kind: 'user',
  id: 'u',
  text: 'Check the page',
  threadId: 't',
  attachments: [],
};

const browse: Item = {
  kind: 'tool',
  id: 'b',
  tool: 'browser_navigate',
  input: {url: 'https://example.com'},
  output: '',
  status: 'ok',
};

const approval = (
  status: 'pending' | 'approved' | 'rejected',
  id = 'a',
): Item => ({
  kind: 'approval',
  id,
  action: {kind: 'exec', command: 'pnpm test'},
  status,
});

const question: Item = {
  kind: 'approval',
  id: 'q',
  action: {kind: 'question', questions: [{type: 'confirm', prompt: 'Go on?'}]},
  status: 'pending',
};

const end: Item = {kind: 'turn-end', id: 'end', steps: [], durationMs: 1000};

test('the agent waits on the user while an approval is pending in its browsing turn', () => {
  const items = [user, browse, approval('pending')];

  assert.equal(browsingNow(items, true), true);
  assert.deepEqual(agentAsk(items, true), {kind: 'approval', count: 1});
  assert.equal(waitsOnUser(agentAsk(items, true)), true);
});

test('the agent waits on the user while a question is pending', () => {
  const items = [user, browse, question];

  assert.equal(agentAsk(items, true)?.kind, 'question');
  assert.equal(waitsOnUser(agentAsk(items, true)), true);
});

test('once answered, the agent no longer waits and is still browsing', () => {
  const items = [user, browse, approval('approved'), browse];

  assert.equal(waitsOnUser(agentAsk(items, true)), false);
  assert.equal(browsingNow(items, true), true);
});

test('a finished turn or one with nothing asked does not wait on the user', () => {
  assert.equal(waitsOnUser(agentAsk([user, browse], true)), false);
  assert.equal(agentAsk([user, browse, end], false)?.kind, 'done');
  assert.equal(waitsOnUser(agentAsk([user, browse, end], false)), false);
  assert.equal(waitsOnUser(null), false);
});
