import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  cleanPromptSuggestion,
  PROMPT_SUGGESTION_INSTRUCTION,
} from '../src/intelligence/models/prompt-suggestion.ts';
import {chatTranscript} from '../src/intelligence/models/quick-reply.ts';

test('a guess is trimmed', () => {
  assert.equal(
    cleanPromptSuggestion('  Add a test for it \n'),
    'Add a test for it',
  );
});

test('quotes around the guess come off', () => {
  assert.equal(cleanPromptSuggestion('"Add a test"'), 'Add a test');
  assert.equal(cleanPromptSuggestion('\u201cAdd a test\u201d'), 'Add a test');
  assert.equal(
    cleanPromptSuggestion("'Can't you run it?'"),
    "Can't you run it?",
  );
});

test('quotes that belong to the text stay', () => {
  assert.equal(
    cleanPromptSuggestion('`pnpm build` then `pnpm test`'),
    '`pnpm build` then `pnpm test`',
  );

  assert.equal(
    cleanPromptSuggestion('"Rename" it to "foo"'),
    '"Rename" it to "foo"',
  );

  assert.equal(cleanPromptSuggestion('"Add a test'), '"Add a test');
});

test('a last reply longer than the budget keeps its end', () => {
  const out = chatTranscript(
    [
      {role: 'user', content: 'hi'},
      {role: 'assistant', content: `${'a'.repeat(50)} END`},
    ],
    30,
  );

  assert.equal(out.length, 30);
  assert.ok(out.startsWith('Assistant: \u2026'));
  assert.ok(out.endsWith(' END'));
});

test('a transcript that fits is whole', () => {
  assert.equal(
    chatTranscript(
      [
        {role: 'user', content: 'hi'},
        {role: 'assistant', content: 'hello'},
      ],
      100,
    ),
    'User: hi\nAssistant: hello',
  );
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

test('the prompt suggestion instruction matches the expected wording', () => {
  assert.equal(
    PROMPT_SUGGESTION_INSTRUCTION,
    "Write the message the user is most likely to type next, in their voice and worded the way they write: a short, direct request of at most 20 words, telling the assistant what to do. The assistant does the work, so the user never asks whether they should do it themselves. When the assistant asked for a go-ahead, give it. When it asked the user to choose, name the choice. Start with the answer itself and never repeat the assistant's question. Otherwise prefer a concrete next step that follows from the assistant's last message. Reply with only that message, no quotes, preamble or explanation. Reply NO_PREDICTION only if the user has said they are done.",
  );
});
