import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {FlowItemView} from '@n8n-werk/protocol/host-api/flows';

import {
  initialFlowDecisionState,
  receiveFlowView,
  reloadFlowEvidence,
} from '../src/renderer/src/features/board/flow-decision-state.ts';

function viewOf(opts: {
  revision?: number;
  evidenceId?: string;
  hasRequest?: boolean;
}): FlowItemView {
  return {
    item: {
      id: 'item-1',
      objective: 'Fix export',
      threadId: 't1',
      title: 'Fix export',
      stageId: 'build',
      status: opts.hasRequest === false ? 'working' : 'waiting',
      revision: opts.revision ?? 1,
      attempt: {
        id: 'a1',
        stageId: 'build',
        number: 1,
        cause: 'created',
        startedAt: 1,
      },
      ...(opts.hasRequest === false
        ? {}
        : {
            request: {
              id: 'req-1',
              attemptId: 'a1',
              stageId: 'build',
              openedAt: 1,
              kind: 'gate' as const,
              choices: [
                {
                  id: 'continue:prepare-pr',
                  outcome: 'continue' as const,
                  to: 'prepare-pr',
                },
              ],
              ...(opts.evidenceId && {evidenceId: opts.evidenceId}),
            },
          }),
    },
    stages: [
      {id: 'build', name: 'Build'},
      {id: 'prepare-pr', name: 'Prepare PR'},
    ],
    ...(opts.evidenceId && {
      evidence: {
        id: opts.evidenceId,
        attemptId: 'a1',
        at: 1,
        fingerprint: opts.evidenceId,
        turn: 1,
        repos: [],
        files: [],
        fileCount: 0,
        proof: [],
        missing: [],
        said: 'Done.',
      },
    }),
    attempts: [],
    decisions: [],
    comparisons: [],
    evaluated: false,
  };
}

test('holds replacement evidence until reloaded and clears the previous reason', () => {
  const v1 = viewOf({revision: 1, evidenceId: 'ev-1'});
  const v2 = viewOf({revision: 2, evidenceId: 'ev-2'});

  let state = receiveFlowView(initialFlowDecisionState(), v1);
  assert.equal(state.view?.evidence?.id, 'ev-1');
  assert.equal(state.openedOn, 'ev-1');
  assert.equal(state.pendingView, null);

  // User types a reason while reading ev-1, then worker submits replacement evidence ev-2.
  state = {...state, reason: 'Looks good to me', error: 'Previous error'};
  state = receiveFlowView(state, v2);

  assert.equal(state.view?.evidence?.id, 'ev-1');
  assert.equal(state.view?.item.revision, 1);
  assert.equal(state.pendingView?.evidence?.id, 'ev-2');
  assert.equal(state.reason, '');

  // Reloading promotes ev-2, advances openedOn, and clears any error and reason.
  state = reloadFlowEvidence(state);
  assert.equal(state.view?.evidence?.id, 'ev-2');
  assert.equal(state.openedOn, 'ev-2');
  assert.equal(state.pendingView, null);
  assert.equal(state.reason, '');
  assert.equal(state.error, null);
});

test('loads initial evidence immediately when the dialog opened before capture finished', () => {
  const collecting = viewOf({revision: 1});
  const ready = viewOf({revision: 2, evidenceId: 'ev-1'});

  let state = receiveFlowView(initialFlowDecisionState(), collecting);
  assert.equal(state.openedOn, undefined);
  assert.equal(state.pendingView, null);

  state = receiveFlowView(state, ready);
  assert.equal(state.view?.evidence?.id, 'ev-1');
  assert.equal(state.openedOn, 'ev-1');
  assert.equal(state.pendingView, null);
});

test('clears openedOn when the request closes so a later gate opens immediately', () => {
  const v1 = viewOf({revision: 1, evidenceId: 'ev-1'});
  const closed = viewOf({revision: 2, hasRequest: false});
  const nextGate = viewOf({revision: 3, evidenceId: 'ev-2'});

  let state = receiveFlowView(initialFlowDecisionState(), v1);
  state = {...state, reason: 'Old note'};
  state = receiveFlowView(state, closed);
  assert.equal(state.view?.item.revision, 2);
  assert.equal(state.openedOn, undefined);
  assert.equal(state.reason, '');
  assert.equal(state.pendingView, null);

  state = receiveFlowView(state, nextGate);
  assert.equal(state.view?.item.revision, 3);
  assert.equal(state.view?.evidence?.id, 'ev-2');
  assert.equal(state.openedOn, 'ev-2');
  assert.equal(state.pendingView, null);
});
