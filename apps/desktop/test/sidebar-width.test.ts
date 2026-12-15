import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  fitSidebarWidth,
  PAGE_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from '../src/renderer/src/features/sidebar/use-sidebar-width.ts';

describe('fitSidebarWidth', () => {
  it('keeps the stored width when the window has room', () => {
    assert.equal(fitSidebarWidth(400, 1600, 208), 400);
  });

  it('narrows the sidebar so the page keeps its minimum width', () => {
    assert.equal(
      fitSidebarWidth(SIDEBAR_MAX_WIDTH, 1000, 208),
      1000 - 208 - PAGE_MIN_WIDTH,
    );
  });

  it('never goes below the sidebar minimum', () => {
    assert.equal(
      fitSidebarWidth(SIDEBAR_MAX_WIDTH, 600, 208),
      SIDEBAR_MIN_WIDTH,
    );
  });
});
