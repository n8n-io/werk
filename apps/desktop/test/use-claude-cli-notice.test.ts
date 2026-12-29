import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {shouldShowClaudeCliNotice} from '../src/renderer/src/app/claude-cli-notice-logic.ts';

describe('shouldShowClaudeCliNotice', () => {
  it('returns true when an update is available and neither dismissed nor offered', () => {
    assert.equal(
      shouldShowClaudeCliNotice({
        updateAvailable: true,
        latestVersion: '2.1.358',
        dismissedVersion: null,
        offeredVersion: undefined,
      }),
      true,
    );
  });

  it('returns false when CLI is up to date or latestVersion is unknown', () => {
    assert.equal(
      shouldShowClaudeCliNotice({
        updateAvailable: false,
        latestVersion: '2.1.358',
        dismissedVersion: null,
        offeredVersion: undefined,
      }),
      false,
    );

    assert.equal(
      shouldShowClaudeCliNotice({
        updateAvailable: true,
        latestVersion: null,
        dismissedVersion: null,
        offeredVersion: undefined,
      }),
      false,
    );
  });

  it('stays quiet after the user dismisses that version, and re-notifies only on a newer version', () => {
    assert.equal(
      shouldShowClaudeCliNotice({
        updateAvailable: true,
        latestVersion: '2.1.358',
        dismissedVersion: '2.1.358',
        offeredVersion: undefined,
      }),
      false,
    );

    assert.equal(
      shouldShowClaudeCliNotice({
        updateAvailable: true,
        latestVersion: '2.1.359',
        dismissedVersion: '2.1.358',
        offeredVersion: undefined,
      }),
      true,
    );
  });

  it('does not re-trigger in the same session once already offered', () => {
    assert.equal(
      shouldShowClaudeCliNotice({
        updateAvailable: true,
        latestVersion: '2.1.358',
        dismissedVersion: null,
        offeredVersion: '2.1.358',
      }),
      false,
    );
  });
});
