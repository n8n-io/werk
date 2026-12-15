import assert from 'node:assert/strict';
import {test} from 'node:test';

import {readEvidence, reference} from '../src/memory/evidence';
import type {History} from '../src/stores/workspace/types';

const messages: History = [{role: 'assistant', content: '🎯 quote here'}];
const loc = {threadId: 'a', turn: 7, message: 0, part: 0, start: 3, end: 8};
const allow = async () => true;
const load = async () => ({messages});

test('a reference verifies its exact range, source and whole text', async () => {
  const ref = reference(messages, loc);
  assert.ok(ref);
  assert.equal(await readEvidence(ref, allow, load), 'quote');

  for (const change of [
    {threadId: 'b'},
    {turn: 8},
    {start: 1},
    {toolCallId: 'other'},
    {digest: 'fake'},
  ]) {
    assert.equal(await readEvidence({...ref, ...change}, allow, load), null);
  }

  const edited: History = [{role: 'assistant', content: '🎯 quote changed'}];
  const changed = async () => ({messages: edited});
  assert.equal(await readEvidence(ref, allow, changed), null);
  assert.equal(await readEvidence(ref, allow, async () => null), null);
  assert.equal(reference(messages, {...loc, end: 100}), null);
  assert.equal(reference(messages, {...loc, start: -1}), null);
});

test('denial skips storage and mid-read revocation suppresses output', async () => {
  const ref = reference(messages, loc);
  assert.ok(ref);
  let allowed = false;
  const canRead = async () => allowed;

  const revoke = async () => {
    assert.ok(allowed);
    allowed = false;

    return {messages};
  };

  assert.equal(await readEvidence(ref, canRead, revoke), null);
  allowed = true;
  assert.equal(await readEvidence(ref, canRead, revoke), null);
  assert.equal(allowed, false);
});
