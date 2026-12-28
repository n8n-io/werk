import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {FileDiff} from '@n8n-werk/protocol/host-api/types';

import {
  tabDiffCache,
  tabDiffKey,
} from '../src/renderer/src/features/artifacts/tab-diffs.ts';

const added = (text: string): FileDiff => ({
  original: '',
  modified: text,
  additions: 1,
  deletions: 0,
});

test("a diff tab gets back the diff it showed last, and never another thread's", () => {
  const cache = tabDiffCache();
  const mine = tabDiffKey('thread-a', 'file:unstaged:a.ts');
  const theirs = tabDiffKey('thread-b', 'file:unstaged:a.ts');
  const shown = added('a\n');

  cache.set(mine, shown);

  assert.equal(cache.get(mine), shown);
  assert.equal(cache.get(theirs), undefined);
});

test('a checkout with no thread yet keeps its tabs apart from another worktree', () => {
  const cache = tabDiffCache();
  const main = tabDiffKey(
    {workspaceId: 'p', worktreeId: null},
    'file:staged:a.ts',
  );

  const feature = tabDiffKey(
    {workspaceId: 'p', worktreeId: 'w'},
    'file:staged:a.ts',
  );

  cache.set(main, added('a\n'));

  assert.ok(cache.get(main));
  assert.equal(cache.get(feature), undefined);
});

test('setting null forgets the tab', () => {
  const cache = tabDiffCache();
  cache.set('tab', added('a\n'));
  cache.set('tab', null);

  assert.equal(cache.get('tab'), undefined);
});

test('past the count, the diff shown least recently goes first', () => {
  const cache = tabDiffCache(2, 1_000_000);
  cache.set('a', added('a'));
  cache.set('b', added('b'));
  // Showing a again makes b the oldest.
  cache.get('a');
  cache.set('c', added('c'));

  assert.ok(cache.get('a'));
  assert.equal(cache.get('b'), undefined);
  assert.ok(cache.get('c'));
});

test('past the byte budget the oldest go, and a diff bigger than all of it is not kept', () => {
  // 40 bytes: 20 characters of text.
  const cache = tabDiffCache(10, 40);
  cache.set('a', added('x'.repeat(8)));
  cache.set('b', added('x'.repeat(8)));
  cache.set('c', added('x'.repeat(8)));

  assert.equal(cache.get('a'), undefined);
  assert.ok(cache.get('b'));
  assert.ok(cache.get('c'));

  cache.set('huge', added('x'.repeat(21)));

  assert.equal(cache.get('huge'), undefined);
  assert.ok(cache.get('b'));
  assert.ok(cache.get('c'));
});
