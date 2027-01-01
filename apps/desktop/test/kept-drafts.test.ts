import assert from 'node:assert/strict';
import {before, beforeEach, mock, test} from 'node:test';

import type {Segment} from '../src/renderer/src/features/composer/segments.ts';

const updates: [key: string, entries: Record<string, unknown>][] = [];
const held: Record<string, unknown> = {
  drafts: {'new:p1:local': ['hello'], t1: ['keep me']},
  draftsAt: {'new:p1:local': 1, t1: 2},
};

mock.module('@/lib/view-state', {
  exports: {
    viewState: {
      get: (key: string) => held[key],
      update: (key: string, entries: Record<string, unknown>) =>
        void updates.push([key, entries]),
      subscribe: () => () => {},
    },
  },
});

mock.module('@/lib/archive', {exports: {markFreshlyOpened: () => {}}});

interface KeptDrafts {
  get(key: string): Segment[] | undefined;
  set(key: string, segments: Segment[], at?: number): void;
  drop(key: string): void;
}

// Loaded through a variable so tsconfig.node.json doesn't pull renderer aliases into its program.
const draftsModule = '../src/renderer/src/features/composer/kept-drafts.ts';
let keptDrafts: KeptDrafts;

before(async () => {
  ({keptDrafts} = await import(draftsModule));
});

beforeEach(() => void updates.splice(0));

test('a sent draft is the only one touched on the host', () => {
  keptDrafts.drop('new:p1:local');
  assert.equal(keptDrafts.get('new:p1:local'), undefined);

  assert.deepEqual(updates, [
    ['drafts', {'new:p1:local': null}],
    ['draftsAt', {'new:p1:local': null}],
  ]);
});

test('typing saves that draft alone, without its images', () => {
  keptDrafts.set('t1', ['look at ', {image: 'a1'}], 5);

  assert.deepEqual(updates, [
    ['drafts', {t1: ['look at ']}],
    ['draftsAt', {t1: 5}],
  ]);
});

test('a draft of nothing but an image is not saved', () => {
  keptDrafts.set('t1', [{image: 'a1'}], 6);

  assert.deepEqual(updates, [
    ['drafts', {t1: null}],
    ['draftsAt', {t1: null}],
  ]);
});
