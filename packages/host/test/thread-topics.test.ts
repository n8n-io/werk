import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {extractTurns} from '../src/threads/thread-topics.ts';

test('extractTurns preserves 0-based turn.started indices and flags resume turns', () => {
  const events: CoreEvent[] = [
    {
      seq: 0,
      sessionId: 't1',
      type: 'turn.started',
      at: 1000,
      text: 'How should we track Guardrails usage?',
    },
    {
      seq: 1,
      sessionId: 't1',
      type: 'turn.started',
      at: 2000,
      text: 'Continue',
      intent: {kind: 'resume', after: 'stopped'},
    },
    {
      seq: 2,
      sessionId: 't1',
      type: 'turn.started',
      at: 3000,
      text: 'Switching gears: check Q4 eval dashboard latency.',
    },
  ];

  const turns = extractTurns(events);
  assert.deepEqual(turns, [
    {
      turnIndex: 0,
      text: 'How should we track Guardrails usage?',
      at: 1000,
      isResume: false,
    },
    {
      turnIndex: 1,
      text: 'Continue',
      at: 2000,
      isResume: true,
    },
    {
      turnIndex: 2,
      text: 'Switching gears: check Q4 eval dashboard latency.',
      at: 3000,
      isResume: false,
    },
  ]);
});
