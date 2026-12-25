import {existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';

import {z} from 'zod';

import type {ForwardedCall} from './forwarder.ts';

export const AttemptMetrics = z.object({
  /** From handing Loop the prompt to Loop exiting. */
  wallMs: z.number().int(),
  llm: z.object({
    calls: z.number().int(),
    /** Calls the provider or the forwarder refused, e.g. 4xx/5xx. */
    failedCalls: z.number().int(),
    /** Wall time with at least one model call open: how long the run waited on models. */
    waitMs: z.number().int(),
    /** The calls' durations added up; above waitMs when calls overlapped (subagents). */
    callMsTotal: z.number().int(),
    /** Waits before each call's first byte, added up: time before anything streamed back. */
    firstByteMsTotal: z.number().int(),
    medianCallMs: z.number().nullable(),
    medianFirstByteMs: z.number().nullable(),
  }),
  tools: z.object({
    calls: z.number().int(),
    failed: z.number().int(),
    /** Calls per tool name. */
    byName: z.record(z.string(), z.number().int()),
    /** Operations inside run_script calls (reads, searches, shell commands...). */
    scriptSteps: z.number().int(),
    /** Wall time with at least one tool call running. */
    busyMs: z.number().int(),
    /** Calls that ran for SLOW_TOOL_MS or longer, slowest first: a hung test run shows up here. */
    slow: z.array(
      z.object({
        tool: z.string(),
        title: z.string().nullable(),
        ms: z.number().int(),
      }),
    ),
  }),
  turns: z.object({
    /** Prompts the user (or simulated user) sent. */
    user: z.number().int(),
    /** Model responses: each is one step of the agent's loop (its own and its subagents'). */
    model: z.number().int(),
  }),
  /**
   * Model calls Loop makes for itself rather than for the task (memory observer, thread title, auto-approval…),
   * from the usage ledger. Counted in llm and in the cost, but not as turns.
   */
  background: z.object({
    calls: z.number().int(),
    costUsd: z.number(),
    /** Time the memory observer reported spending; other background calls don't report theirs. */
    observerMs: z.number().int(),
    byFeature: z.record(z.string(), z.number().int()),
  }),
  tokens: z.object({
    input: z.number().int(),
    output: z.number().int(),
    cacheRead: z.number().int(),
    cacheWrite: z.number().int(),
    reasoning: z.number().int(),
  }),
  /** Wall time with neither a model call nor a tool call open: Loop's own overhead. */
  otherMs: z.number().int(),
});

export type AttemptMetrics = z.infer<typeof AttemptMetrics>;

export const ChangeSize = z.object({
  files: z.number().int(),
  added: z.number().int(),
  removed: z.number().int(),
  /** The part of the above in test files. */
  testFiles: z.number().int(),
  testAdded: z.number().int(),
  testRemoved: z.number().int(),
  /** Files created, and files deleted. */
  newFiles: z.number().int(),
  deletedFiles: z.number().int(),
});

export type ChangeSize = z.infer<typeof ChangeSize>;

const TEST_PATH =
  /(^|\/)(test|tests|__tests__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** How big a unified diff is: files, lines added and removed, split into test and source. */
export function changeSize(patch: string): ChangeSize {
  const size: ChangeSize = {
    files: 0,
    added: 0,
    removed: 0,
    testFiles: 0,
    testAdded: 0,
    testRemoved: 0,
    newFiles: 0,
    deletedFiles: 0,
  };

  let isTest = false;
  let inHunk = false;

  for (const line of patch.split('\n')) {
    const file = /^diff --git a\/.* b\/(.*)$/.exec(line);

    if (file) {
      size.files++;
      isTest = TEST_PATH.test(file[1]!);
      if (isTest) size.testFiles++;
      inHunk = false;
    } else if (line.startsWith('new file mode')) size.newFiles++;
    else if (line.startsWith('deleted file mode')) size.deletedFiles++;
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+')) {
      size.added++;
      if (isTest) size.testAdded++;
    } else if (inHunk && line.startsWith('-')) {
      size.removed++;
      if (isTest) size.testRemoved++;
    }
  }

  return size;
}

/** Lines added and removed outside tests: hidden tests are left out of the real fix, so an agent's own can't count either. */
export function sourceLines(c: ChangeSize): number {
  return c.added + c.removed - c.testAdded - c.testRemoved;
}

/** One line of Loop's stream-json output, with when the harness received it. */
export interface StreamLine {
  at: number;
  event: {
    type?: string;
    callId?: string;
    tool?: string;
    ok?: boolean;
    scriptSteps?: unknown[];
    input?: {title?: unknown; command?: unknown} | null;
    phase?: string;
    durationMs?: number;
  };
}

/** A tool call at least this long is listed in tools.slow. */
const SLOW_TOOL_MS = 60_000;

/** Ledger features that are the task's own work; every other feature is Loop working for itself. */
const TASK_FEATURES = new Set(['agent', 'subagent']);

type Span = [number, number];

/** Total length covered by the spans, overlaps counted once. */
export function covered(spans: Span[]): number {
  const sorted = spans.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = -Infinity;

  for (const [a, b] of sorted) {
    if (b <= end) continue;
    total += b - Math.max(a, end);
    end = b;
  }

  return total;
}

function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;

  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

function label(input: StreamLine['event']['input']): string | null {
  const v = input?.title ?? input?.command;

  return typeof v === 'string' ? v.slice(0, 120) : null;
}

function toolSpans(lines: StreamLine[]) {
  const started = new Map<
    string,
    {at: number; tool: string; title: string | null}
  >();

  const spans: Span[] = [];
  const slow: AttemptMetrics['tools']['slow'] = [];
  let observerMs = 0;
  const byName: Record<string, number> = {};
  let failed = 0;
  let scriptSteps = 0;
  let user = 0;

  for (const {at, event} of lines) {
    if (event.type === 'turn.started') user++;
    if (event.type === 'memory.updated' && event.phase === 'observed')
      observerMs += event.durationMs ?? 0;
    if (!event.callId) continue;

    if (event.type === 'tool.started') {
      // Loop announces a call while the model is still writing it, then again with its input when it runs.
      const tool = event.tool ?? 'unknown';
      const prev = started.get(event.callId);
      if (!prev) byName[tool] = (byName[tool] ?? 0) + 1;
      started.set(event.callId, {
        at,
        tool,
        title: label(event.input) ?? prev?.title ?? null,
      });
    } else if (event.type === 'tool.finished') {
      const s = started.get(event.callId);

      if (s) {
        spans.push([s.at, at]);
        if (at - s.at >= SLOW_TOOL_MS)
          slow.push({tool: s.tool, title: s.title, ms: at - s.at});
      }

      if (event.ok === false) failed++;
      scriptSteps += event.scriptSteps?.length ?? 0;
    }
  }

  slow.sort((a, b) => b.ms - a.ms);

  return {
    spans,
    byName,
    failed,
    scriptSteps,
    calls: started.size,
    user,
    slow,
    observerMs,
  };
}

interface LedgerLine {
  feature?: string;
  status?: string;
  usage?: Record<string, number>;
  cost?: {total?: number};
}

/** Tokens, and the task's turns and Loop's own calls, from the usage ledger; null without one. */
function ledger(dir: string) {
  const file = join(dir, 'calls.jsonl');
  if (!existsSync(file)) return null;
  const tokens = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    reasoning: 0,
  };

  const byFeature: Record<string, number> = {};
  let taskTurns = 0;
  let backgroundCalls = 0;
  let backgroundUsd = 0;

  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const c = JSON.parse(line) as LedgerLine;
    const u = c.usage ?? {};
    tokens.input += u.input ?? 0;
    tokens.output += u.output ?? 0;
    tokens.cacheRead += u.cacheRead ?? 0;
    tokens.cacheWrite += u.cacheWrite ?? 0;
    tokens.reasoning += u.reasoning ?? 0;

    const feature = c.feature ?? 'agent';

    if (TASK_FEATURES.has(feature)) {
      if (c.status === 'ok') taskTurns++;
    } else {
      backgroundCalls++;
      backgroundUsd += c.cost?.total ?? 0;
      byFeature[feature] = (byFeature[feature] ?? 0) + 1;
    }
  }

  return {tokens, taskTurns, backgroundCalls, backgroundUsd, byFeature};
}

/** What the attempt spent its time on, from the forwarder's timings, Loop's event stream and its usage ledger. */
export function attemptMetrics(opts: {
  startedAt: number;
  wallMs: number;
  calls: ForwardedCall[];
  lines: StreamLine[];
  dir: string;
}): AttemptMetrics {
  const model = opts.calls.filter(c => c.method === 'POST');
  const ok = model.filter(c => c.status < 400);
  const llmSpans = model.map(c => [c.startedAt, c.startedAt + c.ms] as Span);
  const tools = toolSpans(opts.lines);
  const led = ledger(opts.dir);
  const end = opts.startedAt + opts.wallMs;
  const clip = (s: Span[]) =>
    s.map(([a, b]) => [Math.max(a, opts.startedAt), Math.min(b, end)] as Span);

  const firstBytes = ok.flatMap(c =>
    c.firstByteMs === null ? [] : [c.firstByteMs],
  );

  return {
    wallMs: opts.wallMs,
    llm: {
      calls: model.length,
      failedCalls: model.length - ok.length,
      waitMs: covered(clip(llmSpans)),
      callMsTotal: model.reduce((s, c) => s + c.ms, 0),
      firstByteMsTotal: firstBytes.reduce((s, x) => s + x, 0),
      medianCallMs: median(ok.map(c => c.ms)),
      medianFirstByteMs: median(firstBytes),
    },
    tools: {
      calls: tools.calls,
      failed: tools.failed,
      byName: tools.byName,
      scriptSteps: tools.scriptSteps,
      busyMs: covered(clip(tools.spans)),
      slow: tools.slow,
    },
    turns: {user: tools.user, model: led ? led.taskTurns : ok.length},
    background: {
      calls: led?.backgroundCalls ?? 0,
      costUsd: led?.backgroundUsd ?? 0,
      observerMs: tools.observerMs,
      byFeature: led?.byFeature ?? {},
    },
    tokens: led?.tokens ?? {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      reasoning: 0,
    },
    otherMs: Math.max(
      0,
      opts.wallMs - covered(clip([...llmSpans, ...tools.spans])),
    ),
  };
}
