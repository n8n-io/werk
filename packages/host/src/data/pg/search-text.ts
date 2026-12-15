import {memoryMarks} from '@n8n-loop/protocol';
import type {ModelMessage} from 'ai';

const MAX_MESSAGE_SEARCH_CHARS = 32_000;
const MAX_TOOL_CALL_CHARS = 400;
const MAX_TOOL_RESULT_CHARS = 600;

/**
 * Extracts plain searchable text from a single `ModelMessage` (user prompt, assistant text, and compact summaries of
 * tool calls & results) while skipping system-injected `<context>` / `<system_reminder>` blocks so FTS matches real
 * conversation content rather than 30KB raw tool dumps.
 */
export function extractMessageSearchText(message: ModelMessage): string {
  const parts: string[] = [];

  const push = (value: unknown, cap?: number) => {
    if (typeof value !== 'string') return;
    let cleaned = stripInjectedBlocks(value).replace(/\s+/g, ' ').trim();
    if (!cleaned) return;

    if (cap !== undefined && cleaned.length > cap) {
      cleaned = cleaned.slice(0, cap);
    }

    parts.push(cleaned);
  };

  if (typeof message.content === 'string') {
    push(message.content);
  } else if (Array.isArray(message.content)) {
    for (const raw of message.content as readonly Record<string, unknown>[]) {
      const type = raw?.type;

      if (type === 'text' && typeof raw.text === 'string') {
        push(raw.text);
      } else if (type === 'tool-call') {
        const name = typeof raw.toolName === 'string' ? raw.toolName : '';
        const input = raw.input ?? raw.args;
        const inputText =
          typeof input === 'string'
            ? input
            : input !== undefined
              ? safeJson(input)
              : '';

        if (name || inputText)
          push(`${name} ${inputText}`, MAX_TOOL_CALL_CHARS);
      } else if (type === 'tool-result') {
        const name = typeof raw.toolName === 'string' ? raw.toolName : '';
        const output = raw.output ?? raw.result;
        const outText = extractToolOutput(output);
        if (name || outText) push(`${name} ${outText}`, MAX_TOOL_RESULT_CHARS);
      }
    }
  }

  const joined = parts.join('\n').replace(/\s+/g, ' ').trim();

  return joined.length > MAX_MESSAGE_SEARCH_CHARS
    ? joined.slice(0, MAX_MESSAGE_SEARCH_CHARS)
    : joined;
}

function stripInjectedBlocks(text: string): string {
  return text
    .replace(/<context>[\s\S]*?<\/context>/g, ' ')
    .replace(/<system_reminder>[\s\S]*?<\/system_reminder>/g, ' ');
}

function extractToolOutput(output: unknown): string {
  if (typeof output === 'string') return output;
  if (!output || typeof output !== 'object') return '';
  const obj = output as Record<string, unknown>;
  if (typeof obj.value === 'string') return obj.value;

  if (Array.isArray(obj.value)) {
    return obj.value
      .map(item =>
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).text === 'string'
          ? ((item as Record<string, unknown>).text as string)
          : '',
      )
      .filter(Boolean)
      .join('\n');
  }

  return safeJson(output);
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

/**
 * Builds a Postgres `to_tsquery('english', ...)` OR query from a free-text query string for fallback when strict
 * `websearch_to_tsquery('english', ...)` returns 0 hits (e.g. hyphenated identifiers or terms split across turns).
 */
export function buildOrTsQuery(query: string): string | null {
  const tokens = query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .map(t => t.trim())
    .filter(t => t.length >= 2);

  const unique = [...new Set(tokens)].slice(0, 16);
  if (unique.length === 0) return null;

  return unique.join(' | ');
}

export function passageTerms(query: string): string[] {
  return [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_]+/gu))];
}

/** Plain prompts or Session's generated context followed by exactly one
 * original text part. Never infer authorship from attachment descriptions.
 * Paired with passageUserSql: both compare against the original event text. */
export function passageUser(message: ModelMessage) {
  if (message.role !== 'user' || memoryMarks(message).app !== undefined)
    return null;
  const {content} = message;
  if (typeof content === 'string') {
    const text =
      memoryMarks(message).steered && content.endsWith('</system_reminder>')
        ? content.split('\n\n<system_reminder>', 1)[0]!
        : content;
    return {part: 0, text};
  }
  const [first, second] = content;
  if (
    content.length !== 2 ||
    first?.type !== 'text' ||
    second?.type !== 'text' ||
    !/^(<context>|<system_reminder>)/.test(first.text)
  )
    return null;
  return {part: 1, text: second.text};
}

/** Match core turnStarts: steering during an active turn does not start another. */
export function startsTurn(message: ModelMessage): boolean {
  return message.role === 'user' && !memoryMarks(message).steered;
}

/** Computes the 1-based user turn number for each message in a thread's history. */
export function computeMessageTurnNumbers(
  history: readonly ModelMessage[],
): number[] {
  let turn = 0;

  return history.map(m => {
    if (startsTurn(m)) turn++;

    return Math.max(1, turn);
  });
}

export interface ThreadSearchOptions {
  /** Free-text query. When omitted, returns recent matching threads filtered by `threadIds`. */
  query?: string;
  /** Restrict search to these thread ids (e.g. already filtered by project/date). */
  threadIds?: readonly string[];
  limit?: number;
}

export interface ThreadSearchHit {
  threadId: string;
  idx: number;
  /** 1-based user turn number in the thread, when known. */
  turn?: number;
  snippet: string;
  rank: number;
}
