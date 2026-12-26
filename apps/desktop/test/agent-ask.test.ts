import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  agentAsk,
  browsingNow,
  browsingTurnId,
  isPeekMinimized,
  showBrowserPeek,
  togglePeekMinimizedTurn,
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

const baseGate = {
  hasPeek: true,
  chatCovered: false,
  peekInView: false,
  ask: null,
  relayedAskWaiting: false,
  showingProjectPage: false,
  hasProject: true,
  hasItems: true,
};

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

test('showBrowserPeek hides for pending approvals, questions, relayed asks, and layout gates', () => {
  const pendingApproval = agentAsk([user(), browse, approval('pending')], true);
  const pendingQuestion = agentAsk([user(), browse, question], true);
  const answeredApproval = agentAsk(
    [user(), browse, approval('approved'), browse],
    true,
  );

  assert.equal(showBrowserPeek(baseGate), true);
  assert.equal(showBrowserPeek({...baseGate, ask: pendingApproval}), false);
  assert.equal(showBrowserPeek({...baseGate, ask: pendingQuestion}), false);
  assert.equal(showBrowserPeek({...baseGate, relayedAskWaiting: true}), false);
  assert.equal(showBrowserPeek({...baseGate, ask: answeredApproval}), true);

  assert.equal(showBrowserPeek({...baseGate, hasPeek: false}), false);
  assert.equal(showBrowserPeek({...baseGate, chatCovered: true}), false);
  assert.equal(showBrowserPeek({...baseGate, peekInView: true}), false);
  assert.equal(showBrowserPeek({...baseGate, showingProjectPage: true}), false);
  assert.equal(showBrowserPeek({...baseGate, hasProject: false}), false);
  assert.equal(showBrowserPeek({...baseGate, hasItems: false}), false);
});

test('minimized peek state is scoped per thread and browsing turn', () => {
  const turnA1 = browsingTurnId([user('uA1'), browse], true);
  const turnB1 = browsingTurnId([user('uB1'), browse], true);
  assert.equal(turnA1, 'uA1');
  assert.equal(turnB1, 'uB1');

  let state: ReadonlyMap<string, string> = new Map();

  // Minimizing in thread A stays minimized in thread A, even across an approval pause in the same turn.
  state = togglePeekMinimizedTurn(state, 'thread-a', turnA1);
  assert.equal(isPeekMinimized(state, 'thread-a', turnA1), true);
  const turnA1Paused = browsingTurnId(
    [user('uA1'), browse, approval('pending')],
    true,
  );

  assert.equal(isPeekMinimized(state, 'thread-a', turnA1Paused), true);

  // Thread B browsing concurrently is unaffected.
  assert.equal(isPeekMinimized(state, 'thread-b', turnB1), false);

  // Visiting a non-browsing thread C does not clear thread A's minimized state.
  assert.equal(isPeekMinimized(state, 'thread-c', null), false);
  assert.equal(isPeekMinimized(state, 'thread-a', turnA1), true);

  // Starting a new browsing turn in thread A resets it to expanded.
  const turnA2 = browsingTurnId(
    [user('uA1'), browse, end, user('uA2'), browse],
    true,
  );

  assert.equal(turnA2, 'uA2');
  assert.equal(isPeekMinimized(state, 'thread-a', turnA2), false);

  // Toggling off in thread A restores expanded.
  state = togglePeekMinimizedTurn(state, 'thread-a', turnA1);
  assert.equal(isPeekMinimized(state, 'thread-a', turnA1), false);
});

test('minimized peek survives transcript reload (new local id, same seq) and mid-turn steering', () => {
  const initialTurn = browsingTurnId([user('local-1', 10), browse], true);
  assert.equal(initialTurn, '10');

  const state = togglePeekMinimizedTurn(new Map(), 'thread-a', initialTurn);
  assert.equal(isPeekMinimized(state, 'thread-a', initialTurn), true);

  // Reloading the transcript after background progress mints a new local id but keeps the same event seq.
  const reloadedTurn = browsingTurnId(
    [user('local-99', 10), browse, user('local-100', undefined, true)],
    true,
  );

  assert.equal(reloadedTurn, '10');
  assert.equal(isPeekMinimized(state, 'thread-a', reloadedTurn), true);

  // A genuinely new turn has a new seq and resets to expanded.
  const nextTurn = browsingTurnId(
    [user('local-99', 10), browse, end, user('local-101', 25), browse],
    true,
  );

  assert.equal(nextTurn, '25');
  assert.equal(isPeekMinimized(state, 'thread-a', nextTurn), false);
});
