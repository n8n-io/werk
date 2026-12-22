import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {effectiveThreadGroupBy} from '../src/renderer/src/lib/thread-group-by';

describe('effectiveThreadGroupBy', () => {
  it('allows place, status (when connected), and pr on git workspaces', () => {
    assert.equal(
      effectiveThreadGroupBy('place', {isGit: true, issuesConnected: true}),
      'place',
    );

    assert.equal(
      effectiveThreadGroupBy('status', {isGit: true, issuesConnected: true}),
      'status',
    );

    assert.equal(
      effectiveThreadGroupBy('status', {isGit: true, issuesConnected: false}),
      'place',
    );

    assert.equal(
      effectiveThreadGroupBy('pr', {isGit: true, issuesConnected: true}),
      'pr',
    );

    assert.equal(
      effectiveThreadGroupBy('pr', {isGit: true, issuesConnected: false}),
      'pr',
    );
  });

  it('disallows pr on non-git workspaces and keeps place (Threads) and status (when connected)', () => {
    assert.equal(
      effectiveThreadGroupBy('place', {isGit: false, issuesConnected: true}),
      'place',
    );

    assert.equal(
      effectiveThreadGroupBy('pr', {isGit: false, issuesConnected: true}),
      'place',
    );

    assert.equal(
      effectiveThreadGroupBy('pr', {isGit: false, issuesConnected: false}),
      'place',
    );

    assert.equal(
      effectiveThreadGroupBy('status', {isGit: false, issuesConnected: true}),
      'status',
    );

    assert.equal(
      effectiveThreadGroupBy('status', {isGit: false, issuesConnected: false}),
      'place',
    );
  });
});
