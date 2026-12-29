import type {ModelMessage} from 'ai';
import {z} from 'zod';

import {latestResume, turnStarts} from '../../intelligence/memory/marks.ts';
import {
  renderMessage,
  renderPart,
  resultText,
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
const DEFAULT_STEP_LIST_LIMIT = 50;
const MAX_STEP_LIST_LIMIT = 200;

export interface ThreadHistoryReader {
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

/** Session-scoped access to the current thread's messages and optional cross-thread reader, for `run_script`. */
export interface HistoryAccess {
  messages: () => readonly ModelMessage[];
  reader?: ThreadHistoryReader;
}

export interface HistoryStepSummary {
  step: number;
  role: ModelMessage['role'];
  tool?: string;
  toolCallId?: string;
  title?: string;
  outputChars?: number;
  preview: string;
}

export interface HistorySearchHit {
  turn: number;
  step: number;
  role: ModelMessage['role'];
  tool?: string;
  toolCallId?: string;
  line: string;
}

export interface HistoryToolCallRecord {
  turn: number;
  step: number;
  toolCallId: string;
  tool: string;
  input?: unknown;
  output?: string;
}

export interface HistoryListResult {
  totalTurns?: number;
  turns?: {turn: number; preview: string; messages: number}[];
  turn?: number;
  totalSteps?: number;
  steps?: HistoryStepSummary[];
}

export interface HistoryScriptApi {
  list: (opts?: {
    threadId?: string;
    thread_id?: string;
    turn?: number;
    offset?: number;
    limit?: number;
    tail?: number | boolean;
    tool?: string;
  }) => Promise<HistoryListResult>;
  search: (
    pattern:
      | string
      | RegExp
      | {
          pattern?: string | RegExp;
          query?: string | RegExp;
          search?: string | RegExp;
          threadId?: string;
          thread_id?: string;
          role?: string;
          tool?: string;
          newestFirst?: boolean;
          newest_first?: boolean;
          limit?: number;
          includeCurrentTurn?: boolean;
        },
    opts?: {
      threadId?: string;
      thread_id?: string;
      role?: string;
      tool?: string;
      newestFirst?: boolean;
      newest_first?: boolean;
      limit?: number;
      includeCurrentTurn?: boolean;
    },
  ) => Promise<HistorySearchHit[]>;
  read: (
    opts:
      | string
      | {
          threadId?: string;
          thread_id?: string;
          turn?: number;
          toolCallId?: string;
          tool_call_id?: string;
          steps?: number | [number] | [number, number];
          includeToolResults?: boolean;
          include_tool_results?: boolean;
        },
  ) => Promise<string | HistoryToolCallRecord>;
}

type RawPart = {
  type: string;
  toolName?: string;
  toolCallId?: string;
  input?: unknown;
  output?: unknown;
  text?: string;
} & Record<string, unknown>;

function normalizeReader(
  loadThread?:
    | ((threadId: string) => Promise<readonly ModelMessage[] | null>)
    | ThreadHistoryReader,
): ThreadHistoryReader | undefined {
  return typeof loadThread === 'function' ? {loadFull: loadThread} : loadThread;
}

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const n =
    typeof value === 'number' && Number.isFinite(value)
      ? Math.floor(value)
      : fallback;

  return Math.max(min, Math.min(n, max));
}

function cloneValue<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value;

  try {
    return structuredClone(value);
  } catch {
    try {
      return JSON.parse(JSON.stringify(value)) as T;
    } catch {
      return value;
    }
  }
}

function summarizeTurnSteps(
  turnMessages: readonly ModelMessage[],
  opts: {
    offset?: number;
    limit?: number;
    tail?: number | boolean;
    tool?: string;
  } = {},
): {totalSteps: number; steps: HistoryStepSummary[]} {
  // Map toolCallId -> output length so each tool-call step carries its result size.
  const outputCharsByCall = new Map<string, number>();

  for (const m of turnMessages) {
    if (!Array.isArray(m.content)) continue;

    for (const part of m.content as readonly RawPart[]) {
      if (part?.type === 'tool-result' && typeof part.toolCallId === 'string') {
        outputCharsByCall.set(part.toolCallId, resultText(part.output).length);
      }
    }
  }

  const groups: HistoryStepSummary[][] = [];
  let stepNum = 0;

  for (const m of turnMessages) {
    if (m.role === 'tool') continue;
    stepNum++;

    if (Array.isArray(m.content)) {
      const calls = (m.content as readonly RawPart[]).filter(
        p => p?.type === 'tool-call',
      );

      if (calls.length > 0) {
        const stepGroup: HistoryStepSummary[] = [];

        for (const call of calls) {
          const toolName =
            typeof call.toolName === 'string' ? call.toolName : 'tool';

          if (opts.tool && toolName !== opts.tool) continue;
          const inp = call.input as Record<string, unknown> | undefined;
          const title =
            typeof inp?.title === 'string'
              ? inp.title
              : typeof inp?.command === 'string'
                ? clip(inp.command, 100)
                : typeof inp?.path === 'string'
                  ? inp.path
                  : undefined;

          const callId =
            typeof call.toolCallId === 'string' ? call.toolCallId : undefined;

          stepGroup.push({
            step: stepNum,
            role: m.role,
            tool: toolName,
            ...(callId ? {toolCallId: callId} : {}),
            ...(title ? {title} : {}),
            ...(callId && outputCharsByCall.has(callId)
              ? {outputChars: outputCharsByCall.get(callId)}
              : {}),
            preview: clip(
              title || JSON.stringify(call.input ?? {}).replace(/\s+/g, ' '),
              140,
            ),
          });
        }

        if (stepGroup.length > 0) groups.push(stepGroup);

        continue;
      }
    }

    if (opts.tool) continue;
    const text = renderMessage(m, {
      reasoning: false,
      stripSystemBlocks: m.role === 'user',
    })
      .replace(/\s+/g, ' ')
      .trim();

    groups.push([
      {
        step: stepNum,
        role: m.role,
        preview: clip(text, 140),
      },
    ]);
  }

  const totalSteps = stepNum;

  if (opts.tail !== undefined && opts.tail !== false) {
    const rawTail =
      opts.tail === true ? (opts.limit ?? DEFAULT_STEP_LIST_LIMIT) : opts.tail;

    const n = clampInt(
      rawTail,
      DEFAULT_STEP_LIST_LIMIT,
      1,
      MAX_STEP_LIST_LIMIT,
    );

    return {totalSteps, steps: groups.slice(-n).flat()};
  }

  const offset = clampInt(opts.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = clampInt(
    opts.limit,
    DEFAULT_STEP_LIST_LIMIT,
    1,
    MAX_STEP_LIST_LIMIT,
  );

  return {totalSteps, steps: groups.slice(offset, offset + limit).flat()};
}

function compileSearchPattern(pattern: string | RegExp): RegExp {
  // Handle RegExp objects created inside a vm.createContext realm (where instanceof RegExp is false).
  if (
    pattern &&
    typeof pattern === 'object' &&
    'source' in pattern &&
    typeof (pattern as {source: unknown}).source === 'string'
  ) {
    const flags =
      'flags' in pattern &&
      typeof (pattern as {flags: unknown}).flags === 'string'
        ? (pattern as {flags: string}).flags.replace(/[gy]/g, '')
        : 'i';

    return new RegExp((pattern as {source: string}).source, flags);
  }

  return new RegExp(String(pattern), 'i');
}

function searchMessagesStructured(
  messages: readonly ModelMessage[],
  pattern: string | RegExp,
  opts: {
    role?: string;
    tool?: string;
    newestFirst?: boolean;
    limit?: number;
    excludeCallId?: string;
    beforeIndex?: number;
  } = {},
): HistorySearchHit[] {
  const re = compileSearchPattern(pattern);
  const limit = clampInt(opts.limit, MAX_MATCHES, 1, 200);
  const newestFirst = opts.newestFirst ?? true;
  const roleFilter =
    opts.role && !/^(all|\*|any)$/i.test(opts.role.trim())
      ? opts.role.trim()
      : undefined;

  const toolFilter =
    opts.tool && !/^(all|\*|any)$/i.test(opts.tool.trim())
      ? opts.tool.trim()
      : undefined;

  const starts = turnStarts(messages);

  // Precompute turn number and 1-based step number within each turn for every message.
  const turnOfMsg: number[] = Array.from({length: messages.length});
  const stepOfMsg: number[] = Array.from({length: messages.length});
  let curTurn = 0;
  let curStep = 0;
  let nextStartIdx = 0;

  for (let i = 0; i < messages.length; i++) {
    if (starts[nextStartIdx] === i) {
      curTurn++;
      curStep = 0;
      nextStartIdx++;
    }

    if (messages[i]!.role !== 'tool') curStep++;
    turnOfMsg[i] = curTurn || 1;
    stepOfMsg[i] = curStep || 1;
  }

  const effectiveLen =
    opts.beforeIndex !== undefined
      ? Math.max(0, Math.min(opts.beforeIndex, messages.length))
      : messages.length;

  const hits: HistorySearchHit[] = [];
  const startIdx = newestFirst ? effectiveLen - 1 : 0;
  const endIdx = newestFirst ? -1 : effectiveLen;
  const delta = newestFirst ? -1 : 1;

  for (let i = startIdx; i !== endIdx; i += delta) {
    if (hits.length >= limit) break;
    const m = messages[i]!;
    if (roleFilter && m.role !== roleFilter) continue;

    const turn = turnOfMsg[i]!;
    const step = stepOfMsg[i]!;

    if (typeof m.content === 'string') {
      if (toolFilter) continue;
      const rendered = renderMessage(m, {
        reasoning: false,
        stripSystemBlocks: m.role === 'user',
      });

      const lines = rendered.split('\n');

      for (
        let li = newestFirst ? lines.length - 1 : 0;
        newestFirst ? li >= 0 : li < lines.length;
        li += delta
      ) {
        if (hits.length >= limit) break;
        const line = lines[li]!;

        if (re.test(line)) {
          hits.push({turn, step, role: m.role, line: clip(line, 300)});
        }
      }

      continue;
    }

    const parts = m.content as readonly RawPart[];

    for (
      let pi = newestFirst ? parts.length - 1 : 0;
      newestFirst ? pi >= 0 : pi < parts.length;
      pi += delta
    ) {
      if (hits.length >= limit) break;
      const part = parts[pi]!;
      const partTool =
        part.type === 'tool-call' || part.type === 'tool-result'
          ? typeof part.toolName === 'string'
            ? part.toolName
            : undefined
          : undefined;

      if (toolFilter && partTool !== toolFilter) continue;

      const partCallId =
        typeof part.toolCallId === 'string' ? part.toolCallId : undefined;

      if (opts.excludeCallId && partCallId === opts.excludeCallId) continue;
      const rendered = renderPart(part, {
        reasoning: false,
        stripSystemBlocks: m.role === 'user',
      });

      if (!rendered) continue;

      const lines = rendered.split('\n');

      for (
        let li = newestFirst ? lines.length - 1 : 0;
        newestFirst ? li >= 0 : li < lines.length;
        li += delta
      ) {
        if (hits.length >= limit) break;
        const line = lines[li]!;

        if (re.test(line)) {
          hits.push({
            turn,
            step,
            role: m.role,
            ...(partTool ? {tool: partTool} : {}),
            ...(partCallId ? {toolCallId: partCallId} : {}),
            line: clip(line, 300),
          });
        }
      }
    }
  }

  return hits;
}

function readToolCallStructured(
  messages: readonly ModelMessage[],
  toolCallId: string,
): HistoryToolCallRecord | null {
  const starts = turnStarts(messages);
  let curTurn = 0;
  let curStep = 0;
  let nextStartIdx = 0;

  let record: HistoryToolCallRecord | null = null;

  for (let i = 0; i < messages.length; i++) {
    if (starts[nextStartIdx] === i) {
      curTurn++;
      curStep = 0;
      nextStartIdx++;
    }

    const m = messages[i]!;
    if (m.role !== 'tool') curStep++;
    if (!Array.isArray(m.content)) continue;

    for (const part of m.content as readonly RawPart[]) {
      if (part?.toolCallId !== toolCallId) continue;

      if (!record) {
        record = {
          turn: curTurn || 1,
          step: curStep || 1,
          toolCallId,
          tool: typeof part.toolName === 'string' ? part.toolName : 'tool',
        };
      }

      if (part.type === 'tool-call') {
        record.input = cloneValue(part.input);
      } else if (part.type === 'tool-result') {
        record.output = resultText(part.output);
      }
    }
  }

  return record;
}

function sliceTurnBySteps(
  turnMessages: readonly ModelMessage[],
  range: number | [number] | [number, number],
): readonly ModelMessage[] {
  let a: number;
  let b: number;

  if (typeof range === 'number' && Number.isFinite(range)) {
    a = range;
    b = range;
  } else if (
    Array.isArray(range) &&
    range.length === 1 &&
    typeof range[0] === 'number' &&
    Number.isFinite(range[0])
  ) {
    a = range[0];
    b = range[0];
  } else if (
    Array.isArray(range) &&
    range.length === 2 &&
    typeof range[0] === 'number' &&
    typeof range[1] === 'number' &&
    Number.isFinite(range[0]) &&
    Number.isFinite(range[1])
  ) {
    a = range[0];
    b = range[1];
  } else if (
    Array.isArray(range) &&
    range.length > 2 &&
    range.every(n => typeof n === 'number' && Number.isFinite(n))
  ) {
    const wanted = new Set(range);
    const out: ModelMessage[] = [];
    let curStep = 0;

    for (const m of turnMessages) {
      if (m.role !== 'tool') curStep++;
      if (wanted.has(curStep)) out.push(m);
    }

    return out;
  } else {
    throw new Error(
      'steps must be a step number, a [fromStep, toStep] pair, or a list of step numbers.',
    );
  }

  const fromStep = Math.min(a, b);
  const toStep = Math.max(a, b);
  const out: ModelMessage[] = [];
  let curStep = 0;

  for (const m of turnMessages) {
    if (m.role !== 'tool') curStep++;

    if (curStep >= fromStep && curStep <= toStep) {
      out.push(m);
    }
  }

  return out;
}

/** Structured, composable history API exposed as `history` inside `run_script`. */
export function createHistoryApi(
  access: HistoryAccess,
  runtimeOpts: {excludeCallId?: string} = {},
): HistoryScriptApi {
  const loadMessages = async (
    threadId?: string,
  ): Promise<readonly ModelMessage[]> => {
    if (!threadId) return access.messages();

    if (!access.reader) {
      throw new Error(
        'Reading other threads is not available in this session.',
      );
    }

    const loaded = await access.reader.loadFull(threadId);
    if (!loaded) throw new Error(`Thread ${threadId} was not found.`);

    return loaded;
  };

  const loadTurnMessages = async (
    threadId: string | undefined,
    turn: number,
  ): Promise<readonly ModelMessage[]> => {
    if (threadId && access.reader?.readTurn) {
      const win = await access.reader.readTurn(threadId, turn);

      if (win !== null) {
        if (win.messages.length === 0) {
          throw new Error(`There are ${win.totalTurns} turns.`);
        }

        return win.messages;
      }
    }

    const all = await loadMessages(threadId);
    const starts = turnStarts(all);
    const start = starts[turn - 1];

    if (start === undefined) {
      throw new Error(`There are ${starts.length} turns.`);
    }

    return all.slice(start, starts[turn] ?? all.length);
  };

  return {
    list: async rawOpts => {
      const opts = rawOpts ?? {};
      const threadId = opts.threadId || opts.thread_id || undefined;

      if (opts.turn !== undefined) {
        const turnMessages = await loadTurnMessages(threadId, opts.turn);
        const {totalSteps, steps} = summarizeTurnSteps(turnMessages, opts);

        return {turn: opts.turn, totalSteps, steps};
      }

      const hasTail = opts.tail !== undefined && opts.tail !== false;
      const limit = clampInt(
        typeof opts.tail === 'number' ? opts.tail : opts.limit,
        DEFAULT_TURN_LIST_LIMIT,
        1,
        MAX_TURN_LIST_LIMIT,
      );

      let offset = clampInt(opts.offset, 0, 0, Number.MAX_SAFE_INTEGER);

      if (threadId && access.reader?.listTurns) {
        if (hasTail) {
          const head = await access.reader.listTurns(threadId, 0, 1);

          if (head !== null) {
            const tailOffset = Math.max(0, head.totalTurns - limit);
            const listed = await access.reader.listTurns(
              threadId,
              tailOffset,
              limit,
            );

            if (listed !== null) {
              return {totalTurns: listed.totalTurns, turns: listed.turns};
            }
          }
        } else {
          const listed = await access.reader.listTurns(threadId, offset, limit);

          if (listed !== null) {
            return {totalTurns: listed.totalTurns, turns: listed.turns};
          }
        }
      }

      const all = await loadMessages(threadId);
      const starts = turnStarts(all);

      if (hasTail) {
        offset = Math.max(0, starts.length - limit);
      }

      const slice = starts.slice(offset, offset + limit);
      const turns = slice.map((start, i) => {
        const turnNum = offset + i + 1;
        const end = starts[offset + i + 1] ?? all.length;
        const first = all[start];
        const preview = first
          ? clip(
              renderMessage(first, {
                reasoning: false,
                stripSystemBlocks: true,
              })
                .replace(/\s+/g, ' ')
                .trim(),
              140,
            )
          : '';

        return {turn: turnNum, preview, messages: end - start};
      });

      return {totalTurns: starts.length, turns};
    },

    search: async (rawPattern, rawOpts) => {
      let pattern: string | RegExp;
      let opts = rawOpts ?? {};

      if (
        rawPattern &&
        typeof rawPattern === 'object' &&
        !(
          'source' in rawPattern &&
          typeof (rawPattern as {source: unknown}).source === 'string'
        )
      ) {
        const obj = rawPattern as Record<string, unknown>;
        const extracted = obj.pattern ?? obj.query ?? obj.search;

        if (
          typeof extracted !== 'string' &&
          !(
            extracted &&
            typeof extracted === 'object' &&
            'source' in extracted &&
            typeof (extracted as {source: unknown}).source === 'string'
          )
        ) {
          throw new Error(
            'history.search(pattern, opts?) expects a string or RegExp pattern.',
          );
        }

        pattern = extracted as string | RegExp;
        opts = {...(obj as typeof opts), ...opts};
      } else {
        pattern = rawPattern as string | RegExp;
      }

      const threadId = opts.threadId || opts.thread_id || undefined;
      const messages = await loadMessages(threadId);
      // For multi-turn current threads, skip the visible uncompacted tail of the active turn by default so hits come
      // from prior turns AND any mid-turn compacted portion of the current turn, not the current question or earlier
      // search scripts in this turn. Single-turn threads search the entire turn while excluding this running call.
      let beforeIndex: number | undefined;

      if (!threadId && !opts.includeCurrentTurn) {
        const starts = turnStarts(messages);

        if (starts.length > 1) {
          const lastTurnStart = starts[starts.length - 1]!;
          const resume = latestResume(messages);
          beforeIndex =
            resume && resume.from > lastTurnStart ? resume.from : lastTurnStart;
        }
      }

      const newestFirst = opts.newestFirst ?? opts.newest_first;

      return searchMessagesStructured(messages, pattern, {
        ...opts,
        ...(newestFirst !== undefined ? {newestFirst} : {}),
        ...(!threadId && runtimeOpts.excludeCallId
          ? {excludeCallId: runtimeOpts.excludeCallId}
          : {}),
        ...(beforeIndex !== undefined ? {beforeIndex} : {}),
      });
    },

    read: async rawOpts => {
      if (!rawOpts) {
        throw new Error('Pass turn or toolCallId to history.read().');
      }

      const opts =
        typeof rawOpts === 'string' ? {toolCallId: rawOpts} : rawOpts;

      const threadId = opts.threadId || opts.thread_id || undefined;
      const callId = opts.toolCallId || opts.tool_call_id || undefined;

      if (callId) {
        const messages = await loadMessages(threadId);
        const rec = readToolCallStructured(messages, callId);

        if (!rec) {
          throw new Error(`No tool call with id ${callId}.`);
        }

        return rec;
      }

      if (opts.turn === undefined) {
        throw new Error('Pass turn or toolCallId to history.read().');
      }

      const turnMessages = await loadTurnMessages(threadId, opts.turn);
      const hasSteps = opts.steps !== undefined;
      const selected = hasSteps
        ? sliceTurnBySteps(turnMessages, opts.steps!)
        : turnMessages;

      const includeToolResults =
        opts.includeToolResults ?? opts.include_tool_results ?? hasSteps;

      return selected
        .map(m => `[${m.role}]\n${renderMessageCompact(m, includeToolResults)}`)
        .join('\n\n');
    },
  };
}

/** `read_history`: this thread's or another saved thread's full history, for details observations left out. */
export function historyTool(
  history: () => readonly ModelMessage[],
  loadThread?:
    | ((threadId: string) => Promise<readonly ModelMessage[] | null>)
    | ThreadHistoryReader,
): Tool {
  const reader = normalizeReader(loadThread);

  return toolFromDef({
    description:
      "Read this thread's earlier conversation in full, or another past thread's conversation by passing thread_id (e.g. from memory search). " +
      'Give one of: turn (1-based) for a whole turn, toolCallId for one tool call and its result, or search ' +
      '(a regular expression) to find the turns that mention something. Omit all three with thread_id to list turns (paged with offset/limit). ' +
      'By default tool outputs are summarized as compact placeholders when reading a turn so huge tool dumps do not flood context; pass include_tool_results: true or toolCallId to expand them. ' +
      'Long turns and tool results come in pages; pass offset (a character position) to read on from where the last page ended.',
    readOnly: true,
    concurrent: true,
    schema: z.object({
      thread_id: z
        .string()
        .optional()
        .describe(
          'Optional id of another thread to read (omit to read this thread).',
        ),
      turn: z.number().int().min(1).optional(),
      toolCallId: z.string().optional(),
      search: z.string().optional(),
      offset: z.number().int().min(0).optional(),
      limit: z
        .number()
        .int()
        .min(1)
        .max(MAX_TURN_LIST_LIMIT)
        .optional()
        .describe(
          'When listing turns (thread_id with no turn/toolCallId/search), max turns to return (default 30).',
        ),
      include_tool_results: z
        .boolean()
        .optional()
        .describe(
          'Include full tool outputs when reading a turn (default false: tool outputs are collapsed to compact summaries with their toolCallId).',
        ),
    }),
    async run({
      thread_id,
      turn,
      toolCallId,
      search,
      offset = 0,
      limit = DEFAULT_TURN_LIST_LIMIT,
      include_tool_results = false,
    }) {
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
        if (search) return searchHistory(loaded, search);

        return listTurns(loaded, thread_id, offset, limit);
      }

      const messages = history();
      if (turn !== undefined)
        return readTurn(messages, turn, offset, include_tool_results);
      if (toolCallId) return readToolCall(messages, toolCallId, offset);
      if (search) return searchHistory(messages, search);

      return fail('Give turn, toolCallId or search.');
    },
  });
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
    return renderMessage(message, {
      reasoning: false,
      stripSystemBlocks: message.role === 'user',
    });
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
          `[tool-result ${name}${id ? ` id=${id}` : ''}: ${rendered.length} chars omitted; pass includeToolResults: true or toolCallId="${id}" to inspect]`,
        );
      } else {
        parts.push(rendered);
      }
    } else {
      parts.push(
        renderPart(raw as {type: string} & Record<string, unknown>, {
          reasoning: false,
          stripSystemBlocks: message.role === 'user',
        }),
      );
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
): ToolResult {
  let hits: HistorySearchHit[];

  try {
    hits = searchMessagesStructured(messages, search, {
      newestFirst: true,
      limit: MAX_MATCHES,
    });
  } catch (err) {
    return fail(`Invalid regular expression: ${errorMessage(err)}`);
  }

  const lines = hits.map(
    h =>
      `turn ${h.turn}: [step ${h.step}${h.toolCallId ? ` ${h.toolCallId}` : ''}] ${h.line}`,
  );

  return ok(
    lines.join('\n') || 'No matches.',
    `Searched history for ${search}`,
  );
}

/** The 1-based turn a message index belongs to. */
function turnFinder(messages: readonly ModelMessage[]) {
  const starts = turnStarts(messages);

  return (index: number) => starts.filter(s => s <= index).length;
}
