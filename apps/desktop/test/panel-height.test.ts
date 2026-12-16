import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  fitPanelHeight,
  PANEL_MIN_HEIGHT,
  PANES_MIN_HEIGHT,
} from '../src/renderer/src/app/panel-state.ts';

describe('fitPanelHeight', () => {
  it('keeps the stored height when the page has room', () => {
    assert.equal(fitPanelHeight(400, 1800), 400);
  });

  it('lowers the panel so the panes above it keep their minimum height', () => {
    assert.equal(fitPanelHeight(900, 1000), 1000 - PANES_MIN_HEIGHT);
  });

  it('never goes below the panel minimum', () => {
    assert.equal(fitPanelHeight(900, 300), PANEL_MIN_HEIGHT);
  });
});
