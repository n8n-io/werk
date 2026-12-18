import {createOpenAI} from '@ai-sdk/openai';

import {
  CHATGPT_API_BASE_URL,
  createChatGptFetch,
} from '../subscriptions/chatgpt-oauth.ts';
import type {Adapter} from './adapter.ts';
import {guardedFetch} from './request-guard.ts';

function withExtraBody(extra: Record<string, unknown>): typeof guardedFetch {
  return (input, init) => {
    if (typeof init?.body === 'string') {
      try {
        const parsed = JSON.parse(init.body) as Record<string, unknown>;

        return guardedFetch(input, {
          ...init,
          body: JSON.stringify({...extra, ...parsed}),
        });
      } catch {
        // Non-JSON body; forward unchanged.
      }
    }

    return guardedFetch(input, init);
  };
}

export const openai: Adapter = {
  create: (id, {apiKey, baseURL, headers, extraBody, subscription}) =>
    subscription?.kind === 'chatgpt-oauth'
      ? createOpenAI({
          apiKey: 'chatgpt-subscription',
          baseURL: CHATGPT_API_BASE_URL,
          headers,
          fetch: createChatGptFetch({
            getAccessToken: subscription.getAccessToken,
            extraBody,
            baseFetch: guardedFetch,
          }),
        })(id)
      : createOpenAI({
          apiKey,
          baseURL,
          headers,
          fetch: extraBody ? withExtraBody(extraBody) : guardedFetch,
        })(id),
};
