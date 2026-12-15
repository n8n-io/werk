import type {ModelMessage} from 'ai';
import {z} from 'zod';

import {turnStarts} from '../../intelligence/memory/marks.ts';
import {
  renderMessage,
  renderPart,
} from '../../intelligence/memory/transcript.ts';
import {errorMessage} from '../../shared/errors.ts';
import {safeCut, safeSlice} from '../../shared/text.ts';
import {
  clip,
  toolFromDef,
  fail,
  ok,
  type Tool,
  type ToolResult,
} from './tools/define-tool.ts';

const MAX_OUTPUT = 30_000;
const MAX_MATCHES = 50;
const DEFAULT_TURN_LIST_LIMIT = 30;
const MAX_TURN_LIST_LIMIT = 100;

export interface ThreadHistoryReader {
  /** Issue or reopen a verified passage. The host binds and authorizes the caller. */
  evidence?: (
    request: {threadId?: string; turn: number; quote: string} | {token: string},
    current: (turn: number) => readonly ModelMessage[],
  ) => Promise<{token: string; quote: string; turn: number} | null>;
  /** Optional windowed turn reader backed by SQL so giant threads don't load entirely into RAM. */
  readTurn?: (
    threadId: string,
    turn: number,
  ) => Promise<{messages: readonly ModelMessage[]; totalTurns: number} | null>;
  /** Optional paged turn summary reader backed by SQL. */
  listTurns?: (
    threadId: string,
    offset: number,
    limit: number,
  ) => Promise<{
    totalTurns: number;
    turns: {turn: number; preview: string; messages: number}[];
  } | null>;
  /** Fallback full-thread loader (used for regex `search`, `toolCallId`, or when windowed reads aren't available). */
  loadFull: (threadId: string) => Promise<readonly ModelMessage[] | null>;
}

/** `read_history`: this thread's or another saved thread's full history, for details observations left out. */
export function historyTool(
  history: () => readonly ModelMessage[],
  loadThread?:
    | ((threadId: string) => Promise<readonly ModelMessage[] | null>)
    | ThreadHistoryReader,
): Tool {
  const reader: ThreadHistoryReader | undefined =
    typeof loadThread === 'function' ? {loadFull: loadThread} : loadThread;

  return toolFromDef({
    description:
      "Read this thread's earlier conversation in full, or another past thread's conversation by passing thread_id (e.g. from memory search). " +
      'Give one of: turn (1-based) for a whole turn, toolCallId for one tool call and its result, or search ' +
      '(a regular expression; set literal: true for case-sensitive plain text) to find matching lines. Search offset skips matching lines. Omit all three with thread_id to list turns (paged with offset/limit). ' +
      'By default tool outputs are summarized as compact placeholders when reading a turn so huge tool dumps do not flood context; pass include_tool_results: true or toolCallId to expand them. ' +
      'Long turns and tool results come in pages; pass offset (a character position) to read on from where the last page ended.' +
      (reader?.evidence
        ? ' To verify a unique exact passage, pass turn and quote (optional thread_id). Reopen with evidence alone using the returned token.'
        : ''),
    concurrent: true,
    schema: z.preprocess(
      raw => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
        if (!reader?.evidence && ('quote' in raw || 'evidence' in raw))
          return null;

        return 'search' in raw && raw.search === ''
          ? {...raw, search: undefined}
          : raw;
      },
      z.object({
        thread_id: z
          .string()
          .optional()
          .describe(
            'Optional id of another thread to read (omit to read this thread).',
          ),
        turn: z.number().int().min(1).optional(),
        toolCallId: z.string().optional(),
        search: z.string().min(1).optional(),
        literal: z.boolean().optional(),
        ...(reader?.evidence && {
          quote: z.string().min(1).max(4000).optional(),
          evidence: z.string().min(1).max(4096).optional(),
        }),
        offset: z.number().int().min(0).optional(),
        limit: z
          .number()
          .int()
          .min(1)
          .max(MAX_TURN_LIST_LIMIT)
          .optional()
          .describe(
            'Page size for turn lists (default 30) or matching lines (default and max 50).',
          ),
        include_tool_results: z
          .boolean()
          .optional()
          .describe(
            'Include full tool outputs when reading a turn (default false: tool outputs are collapsed to compact summaries with their toolCallId).',
          ),
      }),
    ),
    async run(input, ctx) {
      if (input.quote !== undefined || input.evidence !== undefined) {
        return verifiedPassage(input, history, reader?.evidence, ctx.subagent);
      }

      const {
        thread_id,
        turn,
        toolCallId,
        search,
        offset = 0,
        limit = DEFAULT_TURN_LIST_LIMIT,
        include_tool_results = false,
      } = input;

      if (thread_id) {
        if (!reader)
          return fail(
            'Reading other threads is not available in this session.',
          );

        // Fast windowed path for reading a single turn of a giant thread without loading the whole thread.
        if (turn !== undefined && reader.readTurn) {
          const win = await reader.readTurn(thread_id, turn);

          if (win !== null) {
            if (win.messages.length === 0)
              return fail(`There are ${win.totalTurns} turns.`);

            return renderTurnMessages(
              win.messages,
              turn,
              offset,
              include_tool_results,
            );
          }
        }

        // Fast paged SQL path for listing turns of a giant thread.
        if (turn === undefined && !toolCallId && !search && reader.listTurns) {
          const listed = await reader.listTurns(thread_id, offset, limit);

          if (listed !== null) {
            return formatTurnSummaries(
              thread_id,
              listed.totalTurns,
              listed.turns,
              offset,
            );
          }
        }

        const loaded = await reader.loadFull(thread_id);
        if (!loaded) return fail(`Thread ${thread_id} was not found.`);

        if (turn !== undefined)
          return readTurn(loaded, turn, offset, include_tool_results);
        if (toolCallId) return readToolCall(loaded, toolCallId, offset);
        if (search) return searchHistory(loaded, search, input);

        return listTurns(loaded, thread_id, offset, limit);
      }

      const messages = history();
      if (turn !== undefined)
        return readTurn(messages, turn, offset, include_tool_results);
      if (toolCallId) return readToolCall(messages, toolCallId, offset);
      if (search) return searchHistory(messages, search, input);

      return fail('Give turn, toolCallId or search.');
    },
  });
}

const verification = z.union([
  z.strictObject({evidence: z.string().min(1).max(4096)}),
  z.strictObject({
    thread_id: z.string().min(1).optional(),
    turn: z.int().positive(),
    quote: z.string().min(1).max(4000),
  }),
]);

async function verifiedPassage(
  input: unknown,
  history: () => readonly ModelMessage[],
  verify: ThreadHistoryReader['evidence'],
  subagent?: boolean,
): Promise<ToolResult> {
  const unavailable = 'Verified passage unavailable.';
  if (!verify || subagent) return fail(unavailable);
  const parsed = verification.safeParse(input);

  if (!parsed.success) {
    return fail(
      'Use evidence alone, or quote with turn and optional thread_id.',
    );
  }

  const data = parsed.data;
  const request =
    'evidence' in data
      ? {token: data.evidence}
      : {threadId: data.thread_id, turn: data.turn, quote: data.quote};

  const result = await verify(request, n => {
    const messages = history();
    const starts = turnStarts(messages);
    const start = starts[n - 1];

    return start === undefined ? [] : messages.slice(start, starts[n]);
  }).catch(() => null);

  if (!result) return fail(unavailable);

  return ok(JSON.stringify(result), `Verified passage in turn ${result.turn}`);
}

function listTurns(
  messages: readonly ModelMessage[],
  threadId: string,
  offset = 0,
  limit = DEFAULT_TURN_LIST_LIMIT,
): ToolResult {
  const starts = turnStarts(messages);
  if (starts.length === 0)
    return ok('Thread has no turns.', `Listed ${threadId}`);

  const clampedLimit = Math.max(1, Math.min(limit, MAX_TURN_LIST_LIMIT));
  const slice = starts.slice(offset, offset + clampedLimit);
  const turns = slice.map((start, i) => {
    const turnNum = offset + i + 1;
    const end = starts[offset + i + 1] ?? messages.length;
    const first = messages[start];
    const preview = first
      ? clip(renderMessage(first).replace(/\s+/g, ' ').trim(), 140)
      : '';

    return {turn: turnNum, preview, messages: end - start};
  });

  return formatTurnSummaries(threadId, starts.length, turns, offset);
}

function formatTurnSummaries(
  threadId: string,
  totalTurns: number,
  turns: readonly {turn: number; preview: string; messages: number}[],
  offset: number,
): ToolResult {
  if (totalTurns === 0) return ok('Thread has no turns.', `Listed ${threadId}`);
  if (turns.length === 0)
    return fail(`Offset ${offset} is past the end (${totalTurns} turns).`);

  const lines = turns.map(t => `turn ${t.turn}: ${clip(t.preview, 140)}`);

  const shownEnd = offset + turns.length;
  const footer =
    shownEnd < totalTurns
      ? `\n… showing turns ${offset + 1}–${shownEnd} of ${totalTurns} (pass offset=${shownEnd} for more, or search="<regex>" to jump directly)`
      : '';

  return ok(
    `Thread ${threadId} (${totalTurns} turns; pass turn=<n> to read one):\n${lines.join('\n')}${footer}`,
    `Listed turns ${offset + 1}–${shownEnd} of ${totalTurns} in ${threadId}`,
  );
}

/** `text` from `offset`, at most MAX_OUTPUT characters, saying where to read on when there's more. */
function page(text: string, offset: number, summary: string): ToolResult {
  if (offset >= text.length && offset > 0)
    return fail(
      `Offset ${offset} is past the end (${text.length} characters).`,
    );
  // Pages end between characters, so the next one, from `end`, starts on one too.
  const end = safeCut(text, offset + MAX_OUTPUT);
  const body = safeSlice(text, offset, end);
  if (end >= text.length) return ok(body, summary);
  const more = `\n… [${text.length - end} more characters; call again with offset ${end}]`;

  return ok(body + more, `${summary} (from ${offset})`);
}

function renderMessageCompact(
  message: ModelMessage,
  includeToolResults: boolean,
): string {
  if (includeToolResults || typeof message.content === 'string') {
    return renderMessage(message);
  }

  if (!Array.isArray(message.content)) return renderMessage(message);

  const parts: string[] = [];

  for (const raw of message.content as readonly Record<string, unknown>[]) {
    if (raw?.type === 'tool-result') {
      const name = typeof raw.toolName === 'string' ? raw.toolName : 'tool';
      const id = typeof raw.toolCallId === 'string' ? raw.toolCallId : '';
      const rendered = renderPart(
        raw as {type: string} & Record<string, unknown>,
      );

      if (rendered.length > 240) {
        parts.push(
          `[tool-result ${name}${id ? ` id=${id}` : ''}: ${rendered.length} chars omitted; pass include_tool_results=true or toolCallId="${id}" to inspect]`,
        );
      } else {
        parts.push(rendered);
      }
    } else {
      parts.push(renderPart(raw as {type: string} & Record<string, unknown>));
    }
  }

  return parts.filter(Boolean).join('\n');
}

function renderTurnMessages(
  turnMessages: readonly ModelMessage[],
  turn: number,
  offset: number,
  includeToolResults: boolean,
): ToolResult {
  const text = turnMessages
    .map(m => `[${m.role}]\n${renderMessageCompact(m, includeToolResults)}`)
    .join('\n\n');

  return page(text, offset, `Read turn ${turn}`);
}

function readTurn(
  messages: readonly ModelMessage[],
  turn: number,
  offset: number,
  includeToolResults = false,
): ToolResult {
  const starts = turnStarts(messages);
  const start = starts[turn - 1];
  if (start === undefined) return fail(`There are ${starts.length} turns.`);
  const end = starts[turn] ?? messages.length;

  return renderTurnMessages(
    messages.slice(start, end),
    turn,
    offset,
    includeToolResults,
  );
}

function readToolCall(
  messages: readonly ModelMessage[],
  toolCallId: string,
  offset: number,
): ToolResult {
  const turnOf = turnFinder(messages);
  const found = messages.flatMap((m, i) => {
    if (typeof m.content === 'string') return [];
    const parts = (
      m.content as ({type: string; toolCallId?: string} & Record<
        string,
        unknown
      >)[]
    ).filter(p => p.toolCallId === toolCallId);

    return parts.map(p => `(turn ${turnOf(i)}) ${renderPart(p)}`);
  });

  if (!found.length) return fail(`No tool call with id ${toolCallId}.`);

  return page(found.join('\n\n'), offset, `Read tool call ${toolCallId}`);
}

function searchHistory(
  messages: readonly ModelMessage[],
  search: string,
  options: {offset?: number; limit?: number; literal?: boolean},
): ToolResult {
  const offset = options.offset ?? 0;
  const limit = Math.min(options.limit ?? MAX_MATCHES, MAX_MATCHES);
  let re: RegExp | undefined;

  try {
    if (!options.literal) re = new RegExp(search, 'i');
  } catch (err) {
    return fail(`Invalid regular expression: ${errorMessage(err)}`);
  }

  const starts = turnStarts(messages);
  const hits: string[] = [];
  const summary = `Searched history for ${search}`;
  let turn = 0;
  let seen = 0;

  for (const [i, message] of messages.entries()) {
    if (starts[turn] === i) turn++;

    for (const line of renderMessage(message).split('\n')) {
      const index = re ? line.search(re) : line.indexOf(search);
      if (index < 0 || seen++ < offset) continue;

      if (hits.length === limit) {
        const next = offset + hits.length;

        return ok(
          `${hits.join('\n')}\n… more matching lines; pass offset=${next} to continue`,
          summary,
        );
      }

      const start = Math.max(0, Math.min(index - 100, line.length - 300));
      const snippet = safeSlice(line, start, start + 300);
      const prefix = start > 0 ? '…' : '';
      const suffix = start + 300 < line.length ? '…' : '';
      hits.push(`turn ${turn}: ${prefix}${snippet}${suffix}`);
    }
  }

  if (!hits.length && offset) return fail(`Only ${seen} matching lines.`);

  return ok(hits.join('\n') || 'No matches.', summary);
}

/** The 1-based turn a message index belongs to. */
function turnFinder(messages: readonly ModelMessage[]) {
  const starts = turnStarts(messages);

  return (index: number) => starts.filter(s => s <= index).length;
}
