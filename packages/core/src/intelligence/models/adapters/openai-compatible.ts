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

/**
 * Newer OpenAI and reasoning models served over OpenAI-compatible gateways reject
 * `max_tokens` with HTTP 400 and ask for `max_completion_tokens` instead.
 * Retry once with the renamed field when a 400 explicitly requests it.
 */
export function withMaxCompletionTokensFallback(
  fetchFn: typeof fetch,
): typeof fetch {
  return async (input, init) => {
    const res = await fetchFn(input, init);
    const body = init?.body;

    if (
      res.status !== 400 ||
      typeof body !== 'string' ||
      !body.includes('"max_tokens"')
    ) {
      return res;
    }

    const detail = await res
      .clone()
      .text()
      .catch(() => '');

    if (!/max_completion_tokens/i.test(detail)) return res;

    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;

      if (
        typeof parsed.max_tokens === 'number' &&
        parsed.max_completion_tokens === undefined
      ) {
        const {max_tokens, ...rest} = parsed;

        return fetchFn(input, {
          ...init,
          body: JSON.stringify({...rest, max_completion_tokens: max_tokens}),
        });
      }
    } catch {
      // Non-JSON body: return original response.
    }

    return res;
  };
}

export const openaiCompatible: Adapter = {
  create(
    id,
    {apiKey, baseURL, headers, supportsStructuredOutputs, providerName},
  ) {
    if (!baseURL) throw new Error(`${providerName} needs a base URL.`);

    return createOpenAICompatible({
      name: 'openaiCompatible',
      apiKey,
      baseURL,
      headers,
      includeUsage: true,
      supportsStructuredOutputs: supportsStructuredOutputs ?? false,
      transformRequestBody: ensureJsonInPrompt,
      fetch: withMaxCompletionTokensFallback(guardedFetch),
    })(id);
  },
};
