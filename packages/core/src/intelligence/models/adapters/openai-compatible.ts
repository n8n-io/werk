import {createOpenAICompatible} from '@ai-sdk/openai-compatible';

import type {Adapter} from './adapter.ts';
import {guardedFetch} from './request-guard.ts';

const JSON_WORD = /\bjson\b/i;
const JSON_INSTRUCTION = 'Respond in valid JSON.';

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';

  return content
    .map(part =>
      part &&
      typeof part === 'object' &&
      typeof (part as {text?: unknown}).text === 'string'
        ? (part as {text: string}).text
        : '',
    )
    .join('\n');
}

/**
 * OpenAI-compatible APIs (including DeepSeek) reject `response_format: {type: 'json_object'}`
 * with HTTP 400 unless at least one message contains the word "json".
 */
function ensureJsonInPrompt(
  args: Record<string, unknown>,
): Record<string, unknown> {
  const format = args.response_format as {type?: unknown} | undefined;
  if (format?.type !== 'json_object') return args;

  const messages = args.messages;
  if (!Array.isArray(messages)) return args;

  const hasJson = messages.some(
    m =>
      m &&
      typeof m === 'object' &&
      JSON_WORD.test(messageText((m as {content?: unknown}).content)),
  );

  if (hasJson) return args;

  const next = [...messages];
  const sysIdx = next.findIndex(
    m =>
      m &&
      typeof m === 'object' &&
      ((m as {role?: unknown}).role === 'system' ||
        (m as {role?: unknown}).role === 'developer'),
  );

  if (sysIdx !== -1) {
    const sys = next[sysIdx] as {role: string; content?: unknown};
    next[sysIdx] = {
      ...sys,
      content: Array.isArray(sys.content)
        ? [...sys.content, {type: 'text', text: JSON_INSTRUCTION}]
        : typeof sys.content === 'string' && sys.content
          ? `${sys.content}\n${JSON_INSTRUCTION}`
          : JSON_INSTRUCTION,
    };
  } else {
    next.unshift({role: 'system', content: JSON_INSTRUCTION});
  }

  return {...args, messages: next};
}

/**
 * Wraps a fetch implementation so OpenAI-compatible `response_format: {type: "json_object"}`
 * requests always include the word "json" in their messages.
 */
export function withOpenAICompatibleDialect(
  fetchFn: typeof fetch,
): typeof fetch {
  return (input, init) => {
    const body = init?.body;

    if (typeof body === 'string' && body.includes('json_object')) {
      try {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        const updated = ensureJsonInPrompt(parsed);

        if (updated !== parsed) {
          return fetchFn(input, {...init, body: JSON.stringify(updated)});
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
      transformRequestBody: ensureJsonInPrompt,
      fetch: guardedFetch,
    })(id);
  },
};
