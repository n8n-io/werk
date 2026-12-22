import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {runningTurnPrompt} from '../src/renderer/src/app/running-turn-prompt.ts';

const ev = (event: Record<string, unknown>): CoreEvent =>
  ({sessionId: 't1', seq: 0, at: 0, ...event}) as CoreEvent;

test('runningTurnPrompt recovers an in-flight user turn prompt after reload', () => {
  const events = [ev({type: 'turn.started', text: 'Fix the flaky test'})];
  assert.equal(runningTurnPrompt(events), 'Fix the flaky test');
});

test('runningTurnPrompt returns null once the turn has finished', () => {
  const events = [
    ev({type: 'turn.started', seq: 0, text: 'First prompt'}),
    ev({type: 'turn.finished', seq: 1}),
  ];

  assert.equal(runningTurnPrompt(events), null);
});

test('runningTurnPrompt ignores app-intent and external turns', () => {
  assert.equal(
    runningTurnPrompt([
      ev({type: 'turn.started', text: 'Auto commit', intent: {kind: 'commit'}}),
    ]),
    null,
  );

  assert.equal(
    runningTurnPrompt([
      ev({type: 'turn.started', text: 'External trigger', external: true}),
    ]),
    null,
  );
});

test('runningTurnPrompt tracks the latest unfinished turn across multi-turn histories', () => {
  const events = [
    ev({type: 'turn.started', seq: 0, text: 'Turn 1'}),
    ev({type: 'turn.finished', seq: 1}),
    ev({type: 'turn.started', seq: 2, text: 'Turn 2'}),
  ];

  assert.equal(runningTurnPrompt(events), 'Turn 2');
});
