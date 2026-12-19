import assert from 'node:assert/strict';
import {test} from 'node:test';

import {CoreEvent} from '@n8n-loop/protocol';

import {
  emptyTranscript,
  reduce,
} from '../src/renderer/src/features/transcript/transcript-reducer.ts';

function apply(events: CoreEvent[]) {
  return reduce(emptyTranscript, {type: 'events', events});
}

test('structured updates survive protocol parsing and transcript reload', () => {
  const card = {
    server: 'fixture',
    subject: 'Run 123',
    label: 'Review',
    link: {label: 'Review PR', url: 'https://example.com/pr/1'},
  };

  const event = CoreEvent.parse({
    type: 'mcp.update',
    sessionId: 's1',
    seq: 1,
    key: 'k',
    message: 'Review PR',
    card,
  });

  const state = reduce(emptyTranscript, {type: 'load', events: [event]});
  const [item] = state.items;
  assert.ok(item?.kind === 'notice');
  assert.deepEqual(item.mcpUpdate, card);
});

test('mcp.update produces an info notice marked mcpUpdate and dedupes by key', () => {
  const state = apply([
    {
      sessionId: 's1',
      seq: 1,
      type: 'mcp.update',
      key: 'k1',
      message: 'fixture · Conveyor run 123 - Question: Which branch?',
    },
    {
      sessionId: 's1',
      seq: 2,
      type: 'mcp.update',
      key: 'k1',
      message: 'fixture · Conveyor run 123 - Question: Which branch?',
    },
    {
      sessionId: 's1',
      seq: 3,
      type: 'mcp.update',
      key: 'k2',
      message: 'fixture · Conveyor run 124 - Completed: ok',
    },
  ]);

  const notices = state.items.filter(i => i.kind === 'notice');
  assert.equal(notices.length, 2);
  assert.equal(notices[0]?.id, 'mcp-update:k1');
  assert.equal(notices[0]?.kind === 'notice' && notices[0].mcpUpdate, true);
  assert.equal(notices[0]?.kind === 'notice' && notices[0].tone, 'info');
  assert.equal(notices[1]?.id, 'mcp-update:k2');
  assert.equal(notices[1]?.kind === 'notice' && notices[1].mcpUpdate, true);
});
