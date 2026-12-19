import assert from 'node:assert/strict';
import {it} from 'node:test';

import {chatGptSignInProblem} from '../src/renderer/src/features/onboarding/chatgpt-sign-in-problem';

it('guides users through recoverable ChatGPT browser failures', () => {
  assert.match(
    chatGptSignInProblem('ChatGPT sign-in timed out. Try again.')
      ?.description ?? '',
    /10 minutes/,
  );

  assert.match(
    chatGptSignInProblem('ChatGPT sign-in was canceled.')?.title ?? '',
    /canceled/,
  );

  assert.match(
    chatGptSignInProblem(
      'Could not open browser for ChatGPT sign-in: unavailable',
    )?.description ?? '',
    /default browser/,
  );
});

it('leaves other errors and normal sign-in alone', () => {
  for (const error of [
    null,
    'No OpenAI models are available yet.',
    'ChatGPT sign-in was rejected (HTTP 403)',
  ]) {
    assert.equal(chatGptSignInProblem(error), null);
  }
});
