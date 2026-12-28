import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {Bot} from '@n8n-werk/protocol/host-api/bots';

import {
  botsForStage,
  reviewersOf,
} from '../src/renderer/src/features/board/stage-bots.ts';

const bot = (
  id: string,
  event: string,
  match: Record<string, string[]>,
  enabled = true,
) =>
  ({
    id,
    triggers: [{enabled, prompt: '', when: {source: 'loop', event, match}}],
  }) as unknown as Bot;

const ids = (bots: Bot[]) => bots.map(b => b.id);

test('only bots that review finished work of this board and stage are its reviewers', () => {
  const finished = 'board.stage.finished';
  const bots = [
    bot('here', finished, {workspace: ['a'], stage: ['build']}),
    bot('older', finished, {project: ['a'], stage: ['build']}),
    bot('any', finished, {}),
    bot('elsewhere', finished, {workspace: ['b'], stage: ['build']}),
    bot('later', finished, {workspace: ['a'], stage: ['proof']}),
    bot('watcher', 'board.stage.entered', {workspace: ['a']}),
    bot('off', finished, {workspace: ['a'], stage: ['build']}, false),
  ];

  assert.deepEqual(ids(reviewersOf(bots, 'a', 'build')), [
    'here',
    'older',
    'any',
  ]);

  // The board also lists the ones that only watch.
  assert.deepEqual(ids(botsForStage(bots, 'a', 'build')), [
    'here',
    'older',
    'any',
    'watcher',
  ]);
});
