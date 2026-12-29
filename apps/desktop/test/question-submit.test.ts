import assert from 'node:assert/strict';
import {afterEach, test} from 'node:test';

import {
  getConfirmBeforeSubmit,
  setConfirmBeforeSubmit,
  shouldShowNextButton,
  shouldWaitForSubmit,
} from '../src/renderer/src/lib/question-submit.ts';

afterEach(() => {
  setConfirmBeforeSubmit(true);
});

test('confirm before submitting defaults to true and persists changes', () => {
  assert.equal(getConfirmBeforeSubmit(), true);
  setConfirmBeforeSubmit(false);
  assert.equal(getConfirmBeforeSubmit(), false);
  setConfirmBeforeSubmit(true);
  assert.equal(getConfirmBeforeSubmit(), true);
});

test('single-choice and confirm wait for submit only on the final step when enabled', () => {
  assert.equal(
    shouldWaitForSubmit({
      type: 'choice',
      multiple: false,
      last: true,
      confirmBeforeSubmit: true,
    }),
    true,
  );

  assert.equal(
    shouldWaitForSubmit({
      type: 'confirm',
      multiple: false,
      last: true,
      confirmBeforeSubmit: true,
    }),
    true,
  );

  // Multi-question non-last steps auto-advance even when confirmBeforeSubmit is on.
  assert.equal(
    shouldWaitForSubmit({
      type: 'choice',
      multiple: false,
      last: false,
      confirmBeforeSubmit: true,
    }),
    false,
  );

  assert.equal(
    shouldWaitForSubmit({
      type: 'confirm',
      multiple: false,
      last: false,
      confirmBeforeSubmit: true,
    }),
    false,
  );

  // Turning the setting off restores instant submit on the final step.
  assert.equal(
    shouldWaitForSubmit({
      type: 'choice',
      multiple: false,
      last: true,
      confirmBeforeSubmit: false,
    }),
    false,
  );
});

test('Next button is hidden during auto-advance beat and shown when revisiting an answered step', () => {
  // Non-last single-choice step while auto-advance timer is running: hidden (no flicker).
  assert.equal(
    shouldShowNextButton({
      type: 'choice',
      multiple: false,
      last: false,
      multi: true,
      confirmBeforeSubmit: true,
      hasStepAnswer: true,
      advancing: true,
    }),
    false,
  );

  // Non-last single-choice step revisited via Back (timer not running): shown.
  assert.equal(
    shouldShowNextButton({
      type: 'choice',
      multiple: false,
      last: false,
      multi: true,
      confirmBeforeSubmit: true,
      hasStepAnswer: true,
      advancing: false,
    }),
    true,
  );

  // Final step of single-question card: shown iff confirmBeforeSubmit is on.
  assert.equal(
    shouldShowNextButton({
      type: 'choice',
      multiple: false,
      last: true,
      multi: false,
      confirmBeforeSubmit: true,
      hasStepAnswer: false,
      advancing: false,
    }),
    true,
  );

  assert.equal(
    shouldShowNextButton({
      type: 'choice',
      multiple: false,
      last: true,
      multi: false,
      confirmBeforeSubmit: false,
      hasStepAnswer: false,
      advancing: false,
    }),
    false,
  );

  // Multi-select and text always show the button.
  assert.equal(
    shouldShowNextButton({
      type: 'choice',
      multiple: true,
      last: false,
      multi: true,
      confirmBeforeSubmit: false,
      hasStepAnswer: false,
      advancing: false,
    }),
    true,
  );

  assert.equal(
    shouldShowNextButton({
      type: 'text',
      multiple: false,
      last: true,
      multi: false,
      confirmBeforeSubmit: false,
      hasStepAnswer: false,
      advancing: false,
    }),
    true,
  );
});
