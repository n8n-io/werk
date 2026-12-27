import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  agentAsk,
  browsingNow,
  browsingTurnId,
  waitsOnUser,
} from '../src/renderer/src/features/browser/agent-ask.ts';
import type {Item} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

const user = (id = 'u1', seq?: number, steered?: boolean): Item => ({
  kind: 'user',
  id,
  ...(seq !== undefined && {seq}),
  text: 'Check the page',
  threadId: 't1',
  attachments: [],
  ...(steered && {steered: true}),
});

const browse: Item = {
  kind: 'tool',
  id: 'b1',
  tool: 'browser_open',
  input: {url: 'https://example.com'},
  output: '',
  status: 'ok',
};

const approval = (
  status: 'pending' | 'approved' | 'rejected',
  id = 'a1',
): Item => ({
  kind: 'approval',
  id,
  action: {kind: 'exec', command: 'pnpm test'},
  status,
});

const question: Item = {
  kind: 'approval',
  id: 'q1',
  action: {
    kind: 'question',
    questions: [{type: 'confirm', prompt: 'Go on?'}],
  },
  status: 'pending',
};

const end: Item = {kind: 'turn-end', id: 'end1', steps: [], durationMs: 1000};

test('waitsOnUser is true while an approval or question is pending in a browsing turn', () => {
  const approvalItems = [user(), browse, approval('pending')];
  assert.equal(browsingNow(approvalItems, true), true);
  assert.deepEqual(agentAsk(approvalItems, true), {
    kind: 'approval',
    count: 1,
  });

  assert.equal(waitsOnUser(agentAsk(approvalItems, true)), true);

  const questionItems = [user(), browse, question];
  assert.equal(agentAsk(questionItems, true)?.kind, 'question');
  assert.equal(waitsOnUser(agentAsk(questionItems, true)), true);
});

test('once answered or finished, the agent no longer waits on the user', () => {
  const resumed = [user(), browse, approval('approved'), browse];
  assert.equal(waitsOnUser(agentAsk(resumed, true)), false);
  assert.equal(browsingNow(resumed, true), true);

  const finished = [user(), browse, end];
  assert.equal(agentAsk(finished, false)?.kind, 'done');
  assert.equal(waitsOnUser(agentAsk(finished, false)), false);
  assert.equal(waitsOnUser(null), false);
});

test('browsingTurnId tracks active browsing turns across reloads and new turns', () => {
  assert.equal(browsingTurnId([user('u1'), browse], true), 'u1');
  assert.equal(browsingTurnId([user('local-1', 10), browse], true), '10');
  assert.equal(
    browsingTurnId(
      [user('local-99', 10), browse, user('local-100', undefined, true)],
      true,
    ),
    '10',
  );

  assert.equal(
    browsingTurnId(
      [user('local-99', 10), browse, end, user('local-101', 25), browse],
      true,
    ),
    '25',
  );
});
