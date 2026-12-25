import {createOpenAICompatible} from '@ai-sdk/openai-compatible';

import type {Adapter} from './adapter.ts';
import {guardedFetch} from './request-guard.ts';

const JSON_WORD = /\bjson\b/i;
const JSON_INSTRUCTION = 'Respond in valid JSON.';

function messageContainsJson(content: unknown): boolean {
  if (typeof content === 'string') return JSON_WORD.test(content);
  if (!Array.isArray(content)) return false;

  return content.some(
    part =>
      part &&
      typeof part === 'object' &&
      typeof (part as {text?: unknown}).text === 'string' &&
      JSON_WORD.test((part as {text: string}).text),
  );
}

/**
 * Ensures OpenAI-compatible requests using `response_format: {type: "json_object"}` always include the word
 * "json" in their messages. Many OpenAI-compatible providers (DeepSeek, Groq, Azure, Together, etc.) reject
 * `json_object` requests with HTTP 400 if no message mentions "json".
 */
export function withOpenAICompatibleDialect(
  fetchFn: typeof fetch,
): typeof fetch {
  return (input, init) => {
    const body = init?.body;

    if (typeof body === 'string' && body.includes('json_object')) {
      try {
        const parsed = JSON.parse(body) as {
          response_format?: {type?: unknown};
          messages?: Array<{role?: unknown; content?: unknown}>;
        };

        if (
          parsed?.response_format?.type === 'json_object' &&
          Array.isArray(parsed.messages) &&
          !parsed.messages.some(m => messageContainsJson(m?.content))
        ) {
          const messages = [...parsed.messages];
          const first = messages[0];

          if (
            first &&
            (first.role === 'system' || first.role === 'developer') &&
            typeof first.content === 'string'
          ) {
            messages[0] = {
              ...first,
              content: `${first.content}\n${JSON_INSTRUCTION}`,
            };
          } else if (
            first &&
            (first.role === 'system' || first.role === 'developer') &&
            Array.isArray(first.content)
          ) {
            messages[0] = {
              ...first,
              content: [
                ...first.content,
                {type: 'text', text: JSON_INSTRUCTION},
              ],
            };
          } else {
            messages.unshift({role: 'system', content: JSON_INSTRUCTION});
          }

          return fetchFn(input, {
            ...init,
            body: JSON.stringify({...parsed, messages}),
          });
        }
      } catch {
        // Non-JSON or unexpected payload: pass through untouched.
      }
    }

    return fetchFn(input, init);
  };
}

export const openaiCompatible: Adapter = {
  create(id, {apiKey, baseURL, headers, providerName}) {
    if (!baseURL) throw new Error(`${providerName} needs a base URL.`);

    return createOpenAICompatible({
      name: 'openaiCompatible',
      apiKey,
      baseURL,
      headers,
      fetch: withOpenAICompatibleDialect(guardedFetch),
    })(id);
  },
};
