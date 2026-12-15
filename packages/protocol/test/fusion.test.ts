import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MessageInput, QueueMessageInput} from '../src/host-api/inputs.ts';
import {ClientMsg, CoreEvent} from '../src/index.ts';

const message = {text: 'Compare', attachments: []};
const fast = {mode: 'fast', modelIds: ['a', 'b']};
const balanced = {mode: 'balanced', modelIds: ['a', 'b', 'c']};

test('Fusion survives input checks, session dispatch and turn replay', () => {
  for (const fusion of [
    fast,
    balanced,
    {...fast, mode: 'custom'},
    {...balanced, mode: 'custom'},
  ]) {
    const input = {...message, fusion};
    assert.deepEqual(MessageInput.parse(input), input);
    assert.deepEqual(QueueMessageInput.parse(input), input);
    const msg = {type: 'session.message', ...input};
    assert.deepEqual(ClientMsg.parse(msg), msg);
    const start = {type: 'turn.started', sessionId: 't', seq: 0, ...input};
    assert.deepEqual(CoreEvent.parse(start), start);
  }
});

test('Fusion rejects invalid modes, panel sizes, IDs and additional options', () => {
  for (const fusion of [
    {...fast, mode: 'other'},
    {...fast, mode: 'balanced'},
    {...balanced, mode: 'fast'},
    {...fast, modelIds: ['a', 'a']},
    {...fast, modelIds: ['a', ' ']},
    {mode: 'custom', modelIds: ['a']},
    {mode: 'custom', modelIds: ['a', 'b', 'c', 'd']},
    {...fast, apiKey: 'key'},
  ]) {
    const input = {...message, fusion};
    assert.equal(MessageInput.safeParse(input).success, false);
    assert.equal(QueueMessageInput.safeParse(input).success, false);
    assert.equal(
      ClientMsg.safeParse({type: 'session.message', ...input}).success,
      false,
    );
  }
});

test('Fusion progress replays legacy counts and optional visible responses', () => {
  const progress = {
    phase: 'panel',
    completed: 1,
    total: 2,
    failed: 0,
    inputTokens: 4,
    outputTokens: 3,
  };

  const event = {type: 'fusion.progress', sessionId: 't', seq: 1, progress};
  assert.deepEqual(CoreEvent.parse(event), event);

  const entry = {
    modelId: 'a',
    name: 'A',
    role: 'draft',
    status: 'done',
    text: 'answer',
  };

  const visible = {...event, progress: {...progress, entries: [entry]}};
  assert.deepEqual(CoreEvent.parse(visible), visible);

  for (const invalid of [
    {entries: [{...entry, reasoning: 'hidden'}]},
    {entries: [{...entry, text: 'x'.repeat(64_001)}]},
    {entries: [{...entry, inputTokens: -1}]},
    {failed: -1},
    {completed: 0.5},
    {phase: 'unknown'},
    {draft: 'answer'},
  ]) {
    assert.equal(
      CoreEvent.safeParse({...event, progress: {...progress, ...invalid}})
        .success,
      false,
    );
  }
});
