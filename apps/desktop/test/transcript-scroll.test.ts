import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  applyFinishRestore,
  applyResizeEvent,
  applyScrollEnd,
  applyScrollEvent,
  applyUserUnfollow,
  AWAY_THRESHOLD,
  createScrollMachine,
  FOLLOW_SLACK,
  resetScrollMachine,
  syncScrollMachine,
} from '../src/renderer/src/features/transcript/use-transcript-scroll.ts';

test('growing clientHeight clamps scrollTop down without unfollowing', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 4200,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  // Bottom dock (e.g. job bars / files changed) disappears: clientHeight grows by 140px, browser clamps scrollTop to 4060.
  const t = applyScrollEvent(m, {
    scrollTop: 4060,
    scrollHeight: 5000,
    clientHeight: 940,
  });

  assert.equal(m.mode, 'following');
  assert.equal(t.unfollowed, false);
  assert.equal(t.away, false);
});

test('shrinking scrollHeight clamps scrollTop down without unfollowing', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 4200,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  // A "Worked for…" fold collapses: scrollHeight drops by 1200px, browser clamps scrollTop to 3000.
  const t = applyScrollEvent(m, {
    scrollTop: 3000,
    scrollHeight: 3800,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'following');
  assert.equal(t.unfollowed, false);
  assert.equal(t.away, false);
});

test('HiDPI subpixel scrollTop jitter does not unfollow', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 1300.5,
    scrollHeight: 2100,
    clientHeight: 800,
  });

  const t = applyScrollEvent(m, {
    scrollTop: 1300,
    scrollHeight: 2100,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'following');
  assert.equal(t.unfollowed, false);
  assert.equal(t.away, false);
});

test('genuine upward scroll unfollows even for small movements near the bottom', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 4200,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  // User drags scrollbar up 10px (within FOLLOW_SLACK, but genuine upward delta with no clamp).
  const t1 = applyScrollEvent(m, {
    scrollTop: 4190,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'reading');
  assert.equal(t1.unfollowed, true);
  assert.equal(t1.away, false);

  // User continues scrolling further up past AWAY_THRESHOLD.
  const t2 = applyScrollEvent(m, {
    scrollTop: 4200 - AWAY_THRESHOLD - 40,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'reading');
  assert.equal(t2.unfollowed, false);
  assert.equal(t2.away, true);

  // User scrolls back down into FOLLOW_SLACK: resumes following.
  const t3 = applyScrollEvent(m, {
    scrollTop: 5000 - 800 - FOLLOW_SLACK,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'following');
  assert.equal(t3.reachedEnd, true);
  assert.equal(t3.away, false);
});

test('scroller resize from async bottom bars stays pinned in following mode', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 4200,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  // Job bars and "2 files changed" mount below the scroller: clientHeight shrinks by 120px.
  const t = applyResizeEvent(m, 'scroller', {
    scrollTop: 4200,
    scrollHeight: 5000,
    clientHeight: 680,
  });

  assert.equal(m.mode, 'following');
  assert.equal(t.shouldPin, true);
  assert.equal(t.unfollowed, false);
  assert.equal(t.away, false);
});

test('expanding a fold transitions cleanly to reading instead of snapping to bottom', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 4200,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  // User clicks a "Worked for…" summary to expand it; content grows by 600px below viewport.
  m.pendingFoldExpand = true;
  const t = applyResizeEvent(m, 'content', {
    scrollTop: 4200,
    scrollHeight: 5600,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'reading');
  assert.equal(m.pendingFoldExpand, false);
  assert.equal(t.shouldPin, false);
  assert.equal(t.unfollowed, true);
  assert.equal(t.away, true);

  // Subsequent streamed tokens do not snap the reader back to the bottom.
  const t2 = applyResizeEvent(m, 'content', {
    scrollTop: 4200,
    scrollHeight: 5800,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'reading');
  assert.equal(t2.shouldPin, false);
});

test('jumping mode settles cleanly on scrollend and cancels on user unfollow', () => {
  const m = createScrollMachine();
  m.mode = 'jumping';
  syncScrollMachine(m, {
    scrollTop: 1000,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  // Mid-jump scroll event does not cancel or snap.
  const mid = applyScrollEvent(m, {
    scrollTop: 2500,
    scrollHeight: 5200,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'jumping');
  assert.equal(mid.shouldPin, false);
  assert.equal(mid.away, false);

  // Smooth scroll completes: transitions to following and pins to latest height.
  const end = applyScrollEnd(m, {
    scrollTop: 4200,
    scrollHeight: 5400,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'following');
  assert.equal(end.reachedEnd, true);
  assert.equal(end.shouldPin, true);
  assert.equal(end.away, false);

  // User interrupts an active jump with wheel/pointer: transitions immediately to reading.
  m.mode = 'jumping';
  const interrupted = applyUserUnfollow(m, {
    scrollTop: 2000,
    scrollHeight: 5400,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'reading');
  assert.equal(interrupted.unfollowed, true);
  assert.equal(interrupted.away, true);
});

test('restoring mode ignores interim scroll/resize and resumes following when restored near bottom', () => {
  const m = createScrollMachine();
  m.mode = 'restoring';

  const during = applyScrollEvent(m, {
    scrollTop: 500,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'restoring');
  assert.equal(during.unfollowed, false);
  assert.equal(during.shouldPin, false);

  // Restoring a turn that is already within FOLLOW_SLACK of the bottom resumes following.
  const nearEnd = applyFinishRestore(m, {
    scrollTop: 4190,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  assert.equal(nearEnd.mode, 'following');
  assert.equal(m.mode, 'following');
  assert.equal(nearEnd.away, false);

  // Restoring a turn well above the bottom enters reading and shows away pill.
  m.mode = 'restoring';
  const farUp = applyFinishRestore(m, {
    scrollTop: 1200,
    scrollHeight: 5000,
    clientHeight: 800,
  });

  assert.equal(farUp.mode, 'reading');
  assert.equal(m.mode, 'reading');
  assert.equal(farUp.away, true);
});

test('resetScrollMachine prevents the first scroll event after a thread switch from looking upward', () => {
  const m = createScrollMachine();
  syncScrollMachine(m, {
    scrollTop: 9000,
    scrollHeight: 9800,
    clientHeight: 800,
  });

  resetScrollMachine(m);

  // New thread is much shorter than the previous thread.
  const t = applyScrollEvent(m, {
    scrollTop: 400,
    scrollHeight: 1200,
    clientHeight: 800,
  });

  assert.equal(m.mode, 'following');
  assert.equal(t.unfollowed, false);
  assert.equal(t.away, false);
});
