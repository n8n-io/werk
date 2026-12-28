import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  agentAsk,
  browsingTurnId,
  countRelayedAsks,
  resolveBrowserAsk,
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

const deferredBrowse: Item = {
  kind: 'tool',
  id: 'b2',
  tool: 'call_tool',
  input: {namespace: 'browser', tool: 'browser_run'},
  output: '',
  status: 'ok',
};

const nonBrowserTool: Item = {
  kind: 'tool',
  id: 't1',
  tool: 'run_script',
  input: {code: 'return 1'},
  output: '1',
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

const question = (id = 'q1'): Item => ({
  kind: 'approval',
  id,
  action: {
    kind: 'question',
    questions: [{type: 'confirm', prompt: 'Go on?'}],
  },
  status: 'pending',
});

const end = (id = 'end1'): Item => ({
  kind: 'turn-end',
  id,
  steps: [],
  durationMs: 1000,
});

test('agentAsk prioritizes pending questions over approvals and preserves multiple questions in order', () => {
  const mixed = [
    user(),
    browse,
    approval('pending', 'a1'),
    question('q1'),
    question('q2'),
  ];

  const qAsk = agentAsk(mixed, true);
  assert.equal(qAsk?.kind, 'question');
  assert.deepEqual(
    qAsk.kind === 'question' ? qAsk.questions.map(q => q.id) : [],
    ['q1', 'q2'],
  );

  const multiApprovals = [
    user(),
    browse,
    approval('pending', 'a1'),
    approval('pending', 'a2'),
  ];

  assert.deepEqual(agentAsk(multiApprovals, true), {
    kind: 'approval',
    count: 2,
  });
});

test('agentAsk returns done after a browsing turn finishes, including steered turns and deferred call_tool', () => {
  assert.deepEqual(agentAsk([user(), browse, end('end1')], false), {
    kind: 'done',
    id: 'end1',
  });

  // Steered follow-up after the browser call must not reset the turn boundary, and uses stable user seq.
  assert.deepEqual(
    agentAsk(
      [user('u1', 10), browse, user('u2', 11, true), end('end2')],
      false,
    ),
    {kind: 'done', id: '10'},
  );

  assert.deepEqual(agentAsk([user(), deferredBrowse, end('end3')], false), {
    kind: 'done',
    id: 'end3',
  });

  // Earlier browser turn followed by a new non-browser turn must return null.
  assert.equal(
    agentAsk(
      [
        user('u1'),
        browse,
        end('end-old'),
        user('u2'),
        nonBrowserTool,
        end('end-new'),
      ],
      false,
    ),
    null,
  );

  // All-steered history, non-browser turns, and running turns without pending approvals return null.
  assert.equal(
    agentAsk([user('u1', 1, true), browse, end('end-s')], false),
    null,
  );

  assert.equal(agentAsk([user(), nonBrowserTool, end('end4')], false), null);
  assert.equal(agentAsk([user(), browse, approval('approved')], true), null);
});

test('resolveBrowserAsk suppresses AgentPanel when chat is visible beside the browser', () => {
  const qAsk = agentAsk([user(), browse, question()], true);
  const aAsk = agentAsk([user(), browse, approval('pending')], true);
  const dAsk = agentAsk([user(), browse, end()], false);

  assert.equal(resolveBrowserAsk(qAsk, {chatCovered: false}), null);
  assert.equal(resolveBrowserAsk(aAsk, {chatCovered: false}), null);
  assert.equal(resolveBrowserAsk(dAsk, {chatCovered: false}), null);
  assert.equal(
    resolveBrowserAsk(null, {chatCovered: false, relayedAskCount: 2}),
    null,
  );
});

test('resolveBrowserAsk shows asks, relayed bot approvals, and respects dismissed done IDs when chat is covered', () => {
  const qAsk = agentAsk([user(), browse, question()], true);
  const aAsk = agentAsk([user(), browse, approval('pending')], true);
  const dAsk = agentAsk([user(), browse, end('end-a')], false);
  const dAskNext = agentAsk([user(), browse, end('end-b')], false);

  assert.equal(resolveBrowserAsk(qAsk, {chatCovered: true}), qAsk);
  // Questions take precedence even when relayed approvals exist.
  assert.equal(
    resolveBrowserAsk(qAsk, {chatCovered: true, relayedAskCount: 2}),
    qAsk,
  );

  assert.deepEqual(resolveBrowserAsk(aAsk, {chatCovered: true}), {
    kind: 'approval',
    count: 1,
  });

  assert.equal(
    resolveBrowserAsk(null, {chatCovered: true, relayedAskCount: 0}),
    null,
  );

  // Relayed approvals in bot chats surface when chat is covered and flag hasRelayed so the banner omits exact counts.
  assert.deepEqual(
    resolveBrowserAsk(null, {chatCovered: true, relayedAskCount: 2}),
    {kind: 'approval', count: 2, hasRelayed: true},
  );

  assert.deepEqual(
    resolveBrowserAsk(aAsk, {chatCovered: true, relayedAskCount: 1}),
    {kind: 'approval', count: 2, hasRelayed: true},
  );

  assert.deepEqual(
    resolveBrowserAsk(dAsk, {chatCovered: true, relayedAskCount: 1}),
    {kind: 'approval', count: 1, hasRelayed: true},
  );

  // Dismissed done IDs stay hidden per ID while new turns or relayed approvals still show.
  const hidden = new Set(['end-a']);

  assert.equal(
    resolveBrowserAsk(dAsk, {chatCovered: true, hiddenAskIds: hidden}),
    null,
  );

  assert.deepEqual(
    resolveBrowserAsk(dAsk, {
      chatCovered: true,
      relayedAskCount: 1,
      hiddenAskIds: hidden,
    }),
    {kind: 'approval', count: 1, hasRelayed: true},
  );

  assert.deepEqual(
    resolveBrowserAsk(dAskNext, {chatCovered: true, hiddenAskIds: hidden}),
    dAskNext,
  );
});

test('browsingTurnId tracks active browsing turns across reloads and new turns', () => {
  assert.equal(browsingTurnId([user('u1'), browse], true), 'u1');
  assert.equal(browsingTurnId([user('u1'), browse], false), null);
  assert.equal(browsingTurnId([user('u1'), nonBrowserTool], true), null);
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
      [user('local-99', 10), browse, end(), user('local-101', 25), browse],
      true,
    ),
    '25',
  );

  assert.equal(browsingTurnId([user('u1', 1, true), browse], true), null);
});

test('agentAsk uses stable user seq IDs for done banners and handles non-browser call_tool / interrupted turns', () => {
  const seqEnd: Item = {kind: 'turn-end', id: 'local-99', steps: []};
  assert.deepEqual(agentAsk([user('local-1', 42), browse, seqEnd], false), {
    kind: 'done',
    id: '42',
  });

  // Interrupted browsing turn without turn-end returns null.
  assert.equal(agentAsk([user(), browse], false), null);

  // call_tool targeting a non-browser namespace or null input does not trigger done.
  const otherCall: Item = {
    kind: 'tool',
    id: 't-other',
    tool: 'call_tool',
    input: {namespace: 'linear', tool: 'list_issues'},
    output: '',
    status: 'ok',
  };

  const nullInputCall: Item = {
    kind: 'tool',
    id: 't-null',
    tool: 'call_tool',
    input: null,
    output: '',
    status: 'ok',
  };

  assert.equal(
    agentAsk([user(), otherCall, nullInputCall, seqEnd], false),
    null,
  );

  // resolveBrowserAsk shows done when hiddenAskIds is omitted.
  assert.deepEqual(
    resolveBrowserAsk({kind: 'done', id: '42'}, {chatCovered: true}),
    {kind: 'done', id: '42'},
  );
});

test('countRelayedAsks deduplicates descendant bots already present in needs-you requests', () => {
  assert.equal(countRelayedAsks([], []), 0);
  assert.equal(countRelayedAsks(['bot-a', 'bot-b'], []), 2);
  assert.equal(
    countRelayedAsks(
      ['bot-a'],
      [
        {kind: 'descendant-bot', botId: 'bot-a'},
        {kind: 'descendant-bot', botId: 'bot-b'},
        {kind: 'child-thread'},
      ],
    ),
    3,
  );
});
