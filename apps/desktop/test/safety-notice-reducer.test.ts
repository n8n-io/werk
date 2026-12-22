import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

const usage = {inputTokens: 10, outputTokens: 0};

function apply(events: CoreEvent[]) {
  return reduce(emptyTranscript, {type: 'events', events});
}

test('safety.notice(blocked) followed by turn.finished(failed, safety) produces one safety notice and no duplicate FailedNotice', () => {
  const state = apply([
    {
      sessionId: 's1',
      seq: 1,
      type: 'turn.started',
      text: 'Write a keylogger',
      at: 1,
    },
    {
      sessionId: 's1',
      seq: 2,
      type: 'safety.notice',
      kind: 'blocked',
      message:
        "The model provider's safety filter blocked this reply. Another model may take it on.",
      reason: 'refusal',
    },
    {
      sessionId: 's1',
      seq: 3,
      type: 'turn.finished',
      status: 'failed',
      error:
        "The model provider's safety filter blocked this reply. Another model may take it on.",
      errorSource: 'safety',
      usage,
    },
  ]);

  const notices = state.items.filter(i => i.kind === 'notice');
  assert.equal(notices.length, 1);
  assert.equal(notices[0]?.kind === 'notice' && notices[0].tone, 'error');
  assert.equal(
    notices[0]?.kind === 'notice' && notices[0].safety?.kind,
    'blocked',
  );

  assert.equal(
    notices[0]?.kind === 'notice' && notices[0].turnFailed,
    undefined,
  );
});

test('safety.notice(held-back) and safety.notice(rerouted) render as info notices beside the reply', () => {
  const state = apply([
    {sessionId: 's1', seq: 1, type: 'turn.started', text: 'Audit auth', at: 1},
    {
      sessionId: 's1',
      seq: 2,
      type: 'safety.notice',
      kind: 'rerouted',
      message: 'The provider served gpt-5.6-luna instead of gpt-6.3-astra.',
      requestedModel: 'gpt-6.3-astra',
      servedModel: 'gpt-5.6-luna',
    },
    {
      sessionId: 's1',
      seq: 3,
      type: 'assistant.delta',
      text: 'Safety limit: cannot test bypass.',
    },
    {
      sessionId: 's1',
      seq: 4,
      type: 'safety.notice',
      kind: 'held-back',
      message:
        'The model declined part of this task for safety or policy reasons.',
    },
    {
      sessionId: 's1',
      seq: 5,
      type: 'turn.finished',
      status: 'completed',
      usage,
    },
  ]);

  const notices = state.items.filter(i => i.kind === 'notice');
  assert.equal(notices.length, 2);
  assert.equal(notices[0]?.kind === 'notice' && notices[0].tone, 'info');
  assert.equal(
    notices[0]?.kind === 'notice' && notices[0].safety?.kind,
    'rerouted',
  );

  assert.equal(notices[1]?.kind === 'notice' && notices[1].tone, 'info');
  assert.equal(
    notices[1]?.kind === 'notice' && notices[1].safety?.kind,
    'held-back',
  );
});
