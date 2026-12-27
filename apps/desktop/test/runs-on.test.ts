import assert from 'node:assert/strict';
import {test} from 'node:test';

import {runsOn} from '../src/renderer/src/features/threads/runs-on.ts';

/** A start proposal as the thread tool makes it: no action set. */
const start = {
  domain: 'thread' as const,
  threadId: 't-1',
  title: 'Write notes',
  prompt: 'Draft them.',
  workspaceId: 'p-1',
  worktreeId: null,
  placement: 'local' as const,
  places: [],
};

test('a start proposal without an action shows its model, effort and window', () => {
  assert.equal(
    runsOn({
      ...start,
      modelId: 'm-2',
      modelName: 'Claude Opus 5.5',
      effort: 'high',
      contextLimit: 200_000,
    }),
    'Claude Opus 5.5 · High · 200K',
  );

  assert.equal(
    runsOn({
      ...start,
      action: 'start',
      modelId: 'm-2',
      contextLimit: 1_500_000,
    }),
    'm-2 · 1.5M',
  );
});

test('messages, updates and proposals from older builds show none', () => {
  assert.equal(runsOn(start), undefined);
  assert.equal(
    runsOn({...start, action: 'message', modelId: 'm-2', modelName: 'Opus'}),
    undefined,
  );

  assert.equal(
    runsOn({...start, action: 'update', modelId: 'm-2', modelName: 'Opus'}),
    undefined,
  );
});
