import {memoryMarks, type StepUsage} from '@n8n-werk/protocol';
import type {
  ContextMessage,
  ThreadContext,
} from '@n8n-werk/protocol/host-api/types';

import {type Cost, stepCost} from '@/lib/cost';

import {callsOf, json, tokens, typedText} from './context-model';
import {turnMemory} from './memory-model';
import type {Turn} from './use-thread-context';

/** What a prompt is made of. */
export const SEGMENTS = [
  {
    key: 'system',
    label: 'System prompt',
    color: 'bg-[#6f6f6f] dark:bg-[#8d8d8d]',
  },
  {key: 'tools', label: 'Tools', color: 'bg-[#7a4ea3]'},
  {key: 'memory', label: 'Observations', color: 'bg-[#3c8f55]'},
  {
    key: 'history',
    label: 'Earlier messages',
    color: 'bg-[#9b7ee6] dark:bg-[#cbb6ff]',
  },
  {key: 'fresh', label: 'This message', color: 'bg-[#3d86d9]'},
] as const;

export type SegmentKey = (typeof SEGMENTS)[number]['key'];

/** How the provider's cache handled a prompt. */
export const CACHE = [
  {key: 'read', label: 'Read from cache', color: 'bg-[#5aa872]'},
  {key: 'written', label: 'Written to cache', color: 'bg-[#d98a3d]'},
  {
    key: 'uncached',
    label: 'Not cached',
    color: 'bg-[#a39d93] dark:bg-[#c9c4bb]',
  },
] as const;

type CacheKey = (typeof CACHE)[number]['key'];

export interface StepInfo {
  n: number;
  calls: string[];
  cost: Cost | null;
  /** Made on a Claude or ChatGPT plan: `cost` is what it would have cost at API rates. */
  plan?: boolean;
  /** Prompt tokens: the provider's count, or an estimate from characters when it reported none. */
  input: number;
  /** The prompt by part, estimated from characters and scaled to `input`. */
  parts: Record<SegmentKey, number>;
  cache: Record<CacheKey, number>;
  /** Where this call's prompt ends: the reply it produced isn't part of it. */
  end: number;
  /** Messages before this the observations stood in for, so this call never saw them; 0 without observations. */
  replaced: number;
  /** The observation log this call got in their place. */
  observations?: string;
  /** Provider tokens per estimated token: items' sizes times this add up to `input`. */
  scale: number;
  /** The messages this call produced: its reply and the tool results that answer it, `[from, to)`. */
  from: number;
  to: number;
}

export interface TurnInfo {
  text: string;
  steps: StepInfo[];
  /** The last call's prompt by part, and how the cache handled it. */
  sizes: Record<SegmentKey, number>;
  cache: Record<CacheKey, number>;
  total: number;
  /** Across the turn's calls. */
  cost: number;
  read: number;
  written: number;
  outTokens: number;
  /** Where the turn's user message is; messages before it are the earlier conversation. */
  user: number;
  /** Messages the observations stand in for, so the model never saw them; 0 without observations. */
  replaced: number;
  /** The observation log the model got in place of those messages. */
  observations?: string;
  /** Provider tokens per estimated token, for the call `sizes` describe. */
  scale: number;
  /** Where the last call's prompt ends. */
  end: number;
}

/** Where the last call's output stops: at the next message you sent, or the end of the thread. */
function replyEnd(messages: readonly ContextMessage[], from: number): number {
  for (let i = from + 1; i < messages.length; i++)
    if (messages[i]!.role === 'user') return i;

  return messages.length;
}

/** The newest switch to observations that applies to a call whose reply is at `reply`, with the observation. */
type Resumed = ReturnType<typeof resumeBefore>;

function resumeBefore(messages: readonly ContextMessage[], reply: number) {
  for (let i = reply - 1; i >= 0; i--) {
    const {resume} = memoryMarks(messages[i]);
    if (!resume) continue;
    const {observation} = memoryMarks(messages[resume.observation]);

    return observation ? {from: resume.from, observation} : undefined;
  }

  return undefined;
}

const sumOf = (r: Record<string, number>) =>
  Object.values(r).reduce((a, b) => a + b, 0);

const sizeOf = (m: ContextMessage) =>
  typeof m.content === 'string' ? m.content.length : json(m.content).length;

/**
 * What each of a turn's model calls was sent, by part and by cache. `usage` is the turn's recorded usage, one entry per
 * call; `end` is where the turn's messages end.
 */
export function analyseTurn(
  context: ThreadContext,
  turn: Turn,
  usage: readonly (StepUsage | null)[],
  end: number,
): TurnInfo {
  const {messages} = context;
  const before = [0];
  for (const m of messages) before.push(before.at(-1)! + sizeOf(m));

  const memory = turnMemory(messages, turn, end).view;
  const replaced = memory?.resume.from ?? 0;
  const fixed = {
    system: tokens(context.system.length),
    tools: tokens(json(context.tools).length),
  };

  const steps: StepInfo[] = [];
  turn.steps.forEach((s, i) => {
    const u = usage[i] ?? null;
    const prev = steps.at(-1);

    const estimateFor = (r: Resumed | undefined) => {
      const from = r?.from ?? 0;
      // Mid-turn, the model gets the turn's request, then the steps from where the observations end.
      const midTurn = from > turn.user;

      return {
        ...fixed,
        memory: r?.observation.tokens ?? 0,
        // Earlier turns' messages still sent verbatim; none once the switch came after this message.
        history: tokens(Math.max(before[turn.user]! - before[from]!, 0)),
        fresh: tokens(
          before[s.reply]! -
            before[Math.max(from, turn.user)]! +
            (midTurn ? before[turn.user + 1]! - before[turn.user]! : 0),
        ),
      };
    };

    // A long turn can switch to observations mid-way, so each call may have its own resume point. The mark sits where
    // the observations end, but the Observer writes them in the background, so calls made before they were ready still
    // sent the whole history. Of the views the call could have had, take the one its reported size fits.
    const options = [
      resumeBefore(messages, s.reply),
      ...(memory
        ? [{from: memory.resume.from, observation: memory.observation}]
        : [undefined]),
    ];

    const fit = (r: Resumed | undefined) =>
      u?.inputTokens
        ? Math.abs(Math.log(u.inputTokens / Math.max(sumOf(estimateFor(r)), 1)))
        : 0;

    const resume = options.reduce((a, b) => (fit(b) < fit(a) ? b : a));
    const from = resume?.from ?? 0;
    const estimate = estimateFor(resume);

    const input = u?.inputTokens ?? sumOf(estimate);
    let scale = input / Math.max(sumOf(estimate), 1);
    let parts = Object.fromEntries(
      Object.entries(estimate).map(([k, v]) => [k, Math.round(v * scale)]),
    ) as StepInfo['parts'];

    // Within a turn the prompt only grows, so the provider's count went up by exactly what was added since the last
    // call. When both calls were reported and saw the same view, keep the earlier call's split of the fixed parts and
    // give the real difference to this message, rather than rescaling the whole estimate each call.
    const prevFresh = prev?.parts.fresh ?? 0;
    const grown =
      prev && u?.inputTokens && usage[i - 1]?.inputTokens
        ? input - prev.input
        : undefined;

    if (
      prev &&
      grown !== undefined &&
      grown >= 0 &&
      prev.replaced === from &&
      prev.observations === resume?.observation.observations
    ) {
      parts = {...prev.parts, fresh: prevFresh + grown};
      // Item rows share one scale across parts; keep the earlier call's so the fixed rows don't move either.
      scale = prev.scale;
    }

    const read = u?.cacheReadTokens ?? 0;
    const written = u?.cacheWriteTokens ?? 0;

    steps.push({
      n: i + 1,
      calls: callsOf(messages[s.reply]!),
      cost: u ? stepCost(u, context.pricing) : null,
      ...(u?.subscription ? {plan: true} : {}),
      input,
      parts,
      cache: {read, written, uncached: Math.max(input - read - written, 0)},
      end: s.reply,
      replaced: from,
      observations: resume?.observation.observations,
      scale,
      from: s.reply,
      to: turn.steps[i + 1]?.reply ?? replyEnd(messages, s.reply),
    });
  });

  const last = steps.at(-1);
  const sizes = last?.parts ?? {
    ...fixed,
    memory: memory?.observation.tokens ?? 0,
    history: tokens(before[turn.user]! - before[replaced]!),
    fresh: 0,
  };

  const sum = (f: (s: StepInfo) => number) =>
    steps.reduce((a, s) => a + f(s), 0);

  return {
    text: typedText(messages[turn.user]!),
    steps,
    sizes,
    cache: last?.cache ?? {read: 0, written: 0, uncached: 0},
    total: Math.max(sumOf(sizes), 1),
    cost: sum(s => s.cost?.total ?? 0),
    read: sum(s => s.cache.read),
    written: sum(s => s.cache.written),
    outTokens: usage
      .slice(0, steps.length)
      .reduce((a, u) => a + (u?.outputTokens ?? 0), 0),
    user: turn.user,
    replaced,
    observations: memory?.observation.observations,
    scale: last?.scale ?? 1,
    end: turn.steps.at(-1)?.reply ?? turn.user + 1,
  };
}
