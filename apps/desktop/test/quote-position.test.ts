import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  type Box,
  placeCommentBox,
  placePill,
  visibleRect,
} from '../src/renderer/src/features/comments/position';

const box = (
  left: number,
  top: number,
  width: number,
  height: number,
): Box => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

const VIEW = {width: 1200, height: 800};

describe('visibleRect', () => {
  it('returns null for empty/detached DOMRect(0, 0, 0, 0)', () => {
    assert.equal(visibleRect(box(0, 0, 0, 0), [], VIEW), null);
    assert.equal(visibleRect(box(100, 100, 0, 20), [], VIEW), null);
    assert.equal(visibleRect(box(100, 100, 80, 0), [], VIEW), null);
  });

  it('returns null when scrolled completely outside the viewport', () => {
    assert.equal(visibleRect(box(200, -40, 120, 20), [], VIEW), null);
    assert.equal(visibleRect(box(200, 810, 120, 20), [], VIEW), null);
    assert.equal(visibleRect(box(-150, 200, 100, 20), [], VIEW), null);
    assert.equal(visibleRect(box(1250, 200, 100, 20), [], VIEW), null);
  });

  it('returns null when scrolled outside a clipping scroll container', () => {
    const transcript = {left: 280, top: 48, right: 1180, bottom: 700};
    // Above the transcript header (still inside the viewport, but clipped by the scroller).
    assert.equal(visibleRect(box(400, 10, 120, 20), [transcript], VIEW), null);
    // Below the transcript bottom (behind the composer).
    assert.equal(visibleRect(box(400, 720, 120, 20), [transcript], VIEW), null);
  });

  it('clips partially scrolled selections to the visible intersection', () => {
    const transcript = {left: 280, top: 48, right: 1180, bottom: 700};
    const visible = visibleRect(box(400, -100, 200, 300), [transcript], VIEW);
    assert.deepEqual(visible, box(400, 48, 200, 152));
  });
});

describe('placePill', () => {
  it('centers above the selection when there is room', () => {
    const pos = placePill(box(500, 300, 100, 20), VIEW);
    assert.equal(pos.left, 500 + 50 - 328 / 2);
    assert.equal(pos.top, 300 - 36 - 8);
  });

  it('flips below the selection when near the top of the viewport', () => {
    const pos = placePill(box(500, 20, 100, 20), VIEW);
    assert.equal(pos.top, 40 + 8);
  });

  it('flips below the selection when near the top of its scroll container (below a tab bar)', () => {
    const transcript = box(306, 76, 966, 580);
    const pos = placePill(box(420, 83, 234, 17), VIEW, undefined, transcript);
    assert.equal(pos.top, 100 + 8);
  });

  it('clamps horizontally inside the viewport margins', () => {
    assert.equal(placePill(box(5, 300, 20, 20), VIEW).left, 12);
    assert.equal(
      placePill(box(1180, 300, 20, 20), VIEW).left,
      VIEW.width - 328 - 12,
    );
  });

  it('clamps vertically inside the viewport when a tall selection fills the screen', () => {
    const pos = placePill(box(400, 10, 300, 780), VIEW);
    assert.equal(pos.top, 8);
  });
});

describe('placeCommentBox', () => {
  it('places below the selection when there is room', () => {
    const pos = placeCommentBox(box(400, 200, 120, 20), VIEW);
    assert.equal(pos.left, 400);
    assert.equal(pos.top, 228);
    assert.equal(pos.bottom, undefined);
  });

  it('flips above the selection when near the bottom of the viewport', () => {
    const pos = placeCommentBox(box(400, 680, 120, 20), VIEW);
    assert.equal(pos.top, undefined);
    assert.equal(pos.bottom, VIEW.height - 680 + 8);
  });

  it('clamps inside the viewport when the selection fills it vertically', () => {
    const pos = placeCommentBox(box(400, 10, 300, 780), VIEW);
    assert.equal(pos.top, 8);
    assert.equal(pos.bottom, undefined);
  });
});
