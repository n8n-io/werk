import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  acceptsPromptSuggestion,
  keepSentPast,
  shownPromptSuggestion,
  type SuggestionKey,
} from '../src/renderer/src/features/composer/prompt-suggestion.ts';

const key = (k: string, extra: Partial<SuggestionKey> = {}): SuggestionKey => ({
  key: k,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  ...extra,
});

const ready = {suggestion: 'Add a test', empty: true, pickerOpen: false};

test('Tab and Right Arrow take the suggestion in an empty box', () => {
  assert.equal(acceptsPromptSuggestion(key('Tab'), ready), true);
  assert.equal(acceptsPromptSuggestion(key('ArrowRight'), ready), true);
});

test('other keys never take it', () => {
  for (const k of ['Enter', 'ArrowLeft', 'ArrowDown', 'Escape', 'a', ' '])
    assert.equal(acceptsPromptSuggestion(key(k), ready), false, k);
});

test('a modifier leaves Tab and Right Arrow to the app', () => {
  for (const mod of ['shiftKey', 'altKey', 'ctrlKey', 'metaKey'] as const) {
    assert.equal(
      acceptsPromptSuggestion(key('Tab', {[mod]: true}), ready),
      false,
      mod,
    );

    assert.equal(
      acceptsPromptSuggestion(key('ArrowRight', {[mod]: true}), ready),
      false,
      mod,
    );
  }
});

test('an IME composing keeps the key', () => {
  assert.equal(
    acceptsPromptSuggestion(key('Tab', {isComposing: true}), ready),
    false,
  );
});

test('nothing is taken once something is typed', () => {
  assert.equal(
    acceptsPromptSuggestion(key('Tab'), {...ready, empty: false}),
    false,
  );

  assert.equal(
    acceptsPromptSuggestion(key('ArrowRight'), {...ready, empty: false}),
    false,
  );
});

test('an open picker takes Tab first', () => {
  assert.equal(
    acceptsPromptSuggestion(key('Tab'), {...ready, pickerOpen: true}),
    false,
  );
});

test('without a suggestion the keys do what they always did', () => {
  assert.equal(
    acceptsPromptSuggestion(key('Tab'), {...ready, suggestion: null}),
    false,
  );

  assert.equal(
    acceptsPromptSuggestion(key('Tab'), {...ready, suggestion: ''}),
    false,
  );
});

const idle = {
  suggestion: 'Add a test',
  text: '',
  attachments: 0,
  comments: 0,
  running: false,
  sending: false,
  disabled: false,
  dismissed: null,
};

test('shows only in an idle, empty box', () => {
  assert.equal(shownPromptSuggestion(idle), 'Add a test');
  assert.equal(shownPromptSuggestion({...idle, text: 'h'}), null);
  assert.equal(shownPromptSuggestion({...idle, attachments: 1}), null);
  assert.equal(shownPromptSuggestion({...idle, comments: 2}), null);
  assert.equal(shownPromptSuggestion({...idle, running: true}), null);
  assert.equal(shownPromptSuggestion({...idle, sending: true}), null);
  assert.equal(shownPromptSuggestion({...idle, disabled: true}), null);
  assert.equal(shownPromptSuggestion({...idle, suggestion: null}), null);
});

test('the suggestion the user sent past stays hidden, a new one shows', () => {
  assert.equal(shownPromptSuggestion({...idle, dismissed: 'Add a test'}), null);
  assert.equal(
    shownPromptSuggestion({
      ...idle,
      suggestion: 'Ship it',
      dismissed: 'Add a test',
    }),
    'Ship it',
  );
});

test('the hidden suggestion is forgotten once the host clears it, so the same guess can show again', () => {
  // Sent past it: hidden while the host's clear is on its way.
  assert.equal(keepSentPast('Add a test', 'Add a test'), 'Add a test');
  // The host cleared it.
  assert.equal(keepSentPast('Add a test', null), null);
  // A different guess arrived first.
  assert.equal(keepSentPast('Add a test', 'Ship it'), null);
  assert.equal(keepSentPast(null, 'Add a test'), null);
});
