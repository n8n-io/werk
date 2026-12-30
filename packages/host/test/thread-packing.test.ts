import assert from 'node:assert/strict';
import {test} from 'node:test';

import {packHistory, unpackHistory} from '../src/stores/thread-packing';

const user = (text: string, context?: Record<string, string>) => ({
  role: 'user',
  content: text,
  providerOptions: context ? {rokura: {at: 1, context}} : undefined,
});

const tool = (observations: string) => ({
  role: 'tool',
  content: [],
  providerOptions: {
    anthropic: {x: 1},
    rokura: {
      observation: {observations, tokens: 3, covers: 2, at: 1, files: {}},
    },
  },
});

const history = [
  user('a', {Skills: 'S'.repeat(500), Memory: 'one'}),
  tool('- first line\n'),
  user('b', {Skills: 'S'.repeat(500), Memory: 'two'}),
  tool('- first line\n- second line\n'),
  user('c', {Skills: 'S'.repeat(500), Memory: 'two', New: 'x'}),
  tool('- rewritten by the reflector\n'),
  {role: 'assistant', content: 'plain'},
  tool('- rewritten by the reflector\n- and more\n'),
];

test('packing round-trips the history', () => {
  const packed = packHistory(history);
  assert.deepEqual(unpackHistory(JSON.parse(JSON.stringify(packed))), history);
});

test('packed history leaves repeats out', () => {
  const packed = JSON.stringify(packHistory(history));
  assert.equal(packed.split('S'.repeat(500)).length - 1, 1);
  assert.equal(packed.split('- first line').length - 1, 1);
});

test('unpacked files read as they are', () => {
  assert.deepEqual(unpackHistory(history), history);
});

test('packing an unpacked history again gives the same text', () => {
  // The environment comes first and has the date in it, so it changes while what follows it stays.
  const day = (text: string, date: string, more = {}) =>
    user(text, {Environment: date, Skills: 'S', Catalog: 'C', ...more});

  const days = [
    day('a', 'Monday'),
    day('b', 'Monday'),
    day('c', 'Tuesday'),
    tool('- first line\n'),
    day('d', 'Tuesday'),
    day('e', 'Tuesday', {Jobs: 'one'}),
    day('f', 'Wednesday', {Jobs: 'one'}),
    day('g', 'Wednesday'),
  ];

  for (const h of [history, days]) {
    const saved = JSON.stringify(packHistory(h));
    const again = packHistory(unpackHistory(JSON.parse(saved)));
    assert.equal(JSON.stringify(again), saved);
  }
});
