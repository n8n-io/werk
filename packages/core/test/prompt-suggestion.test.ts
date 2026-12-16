import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  cleanPromptSuggestion,
  PROMPT_SUGGESTION_INSTRUCTION,
} from '../src/intelligence/models/prompt-suggestion.ts';

test('a guess is trimmed', () => {
  assert.equal(
    cleanPromptSuggestion('  Add a test for it \n'),
    'Add a test for it',
  );
});

test('quotes around the guess come off', () => {
  assert.equal(cleanPromptSuggestion('"Add a test"'), 'Add a test');
  assert.equal(cleanPromptSuggestion('\u201cAdd a test\u201d'), 'Add a test');
});

test('no guess, empty, too long, or JSON is none', () => {
  assert.equal(cleanPromptSuggestion('NO_PREDICTION'), null);
  assert.equal(cleanPromptSuggestion(' NO_PREDICTION. '), null);
  assert.equal(cleanPromptSuggestion('   '), null);
  assert.equal(cleanPromptSuggestion(undefined), null);
  assert.equal(cleanPromptSuggestion('x'.repeat(1001)), null);
  assert.equal(cleanPromptSuggestion('{"suggestion":null}'), null);
  assert.equal(cleanPromptSuggestion('[]'), null);
});

test('text that only starts like JSON is still a guess', () => {
  assert.equal(
    cleanPromptSuggestion('[WIP] fix the build'),
    '[WIP] fix the build',
  );
});

test("the instruction is Orca's, word for word", () => {
  assert.equal(
    PROMPT_SUGGESTION_INSTRUCTION,
    'Do not call any tools and do not continue the task. Write the message the user is most likely to send you next, worded the way they write to you: a short, direct request of at most 20 words. Prefer a concrete next step that follows from your last reply. Reply with only that message, no quotes or preamble. Reply NO_PREDICTION only if the user has said they are done.',
  );
});
