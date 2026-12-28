import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {pageSlice} from '../src/renderer/src/lib/page-slice';

describe('pageSlice', () => {
  it('shows the first page with remaining count when unexpanded', () => {
    const result = pageSlice([1, 2, 3, 4, 5, 6], 5, 5);

    assert.deepEqual(result.firstPage, [1, 2, 3, 4, 5]);
    assert.deepEqual(result.shown, [1, 2, 3, 4, 5]);
    assert.equal(result.more, 1);
    assert.equal(result.fewer, false);
  });

  it('shows fewer when expanded past the first page', () => {
    const result = pageSlice([1, 2, 3, 4, 5, 6], 10, 5);

    assert.deepEqual(result.firstPage, [1, 2, 3, 4, 5]);
    assert.deepEqual(result.shown, [1, 2, 3, 4, 5, 6]);
    assert.equal(result.more, 0);
    assert.equal(result.fewer, true);
  });

  it('hides fewer once the list shrinks back to a single page', () => {
    const result = pageSlice([1, 2, 3, 4, 5], 10, 5);

    assert.deepEqual(result.firstPage, [1, 2, 3, 4, 5]);
    assert.deepEqual(result.shown, [1, 2, 3, 4, 5]);
    assert.equal(result.more, 0);
    assert.equal(result.fewer, false);
  });

  it('hides fewer when every item beyond the first page is kept visible anyway', () => {
    const items = [
      {id: '1', pinned: false},
      {id: '2', pinned: false},
      {id: '3', pinned: false},
      {id: '4', pinned: false},
      {id: '5', pinned: false},
      {id: '6', pinned: true},
    ];

    const result = pageSlice(items, 10, 5, item => item.pinned);

    assert.equal(result.firstPage.length, 6);
    assert.equal(result.shown.length, 6);
    assert.equal(result.more, 0);
    assert.equal(result.fewer, false);
  });

  it('caps more to one page size at a time', () => {
    const result = pageSlice([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 5, 5);

    assert.equal(result.more, 5);
    assert.equal(result.fewer, false);
  });

  it('handles empty lists and limits below a single page safely', () => {
    const empty = pageSlice([], 10, 5);
    assert.deepEqual(empty, {firstPage: [], shown: [], more: 0, fewer: false});

    const clamped = pageSlice([1, 2, 3, 4, 5, 6], 2, 5);
    assert.deepEqual(clamped.shown, [1, 2, 3, 4, 5]);
    assert.equal(clamped.more, 1);
    assert.equal(clamped.fewer, false);
  });
});
