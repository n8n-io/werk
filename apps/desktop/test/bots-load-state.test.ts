import assert from 'node:assert/strict';
import test from 'node:test';

import {botsDisplayState} from '../src/renderer/src/features/bots/bots-display-state';

test('botsDisplayState distinguishes list, loading, error, and empty states', () => {
  assert.equal(botsDisplayState(0, 'loading'), 'loading');
  assert.equal(botsDisplayState(0, 'error'), 'error');
  assert.equal(botsDisplayState(0, 'ready'), 'empty');
  assert.equal(botsDisplayState(3, 'ready'), 'list');
  assert.equal(botsDisplayState(3, 'error'), 'list');
  assert.equal(botsDisplayState(3, 'loading'), 'list');
});
