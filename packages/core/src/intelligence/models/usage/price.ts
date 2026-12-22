import type {LanguageModelV4Usage} from '@ai-sdk/provider';
import type {
  CallCost,
  CallUsage,
  ModelPrice,
  StepUsage,
} from '@n8n-werk/protocol';

const count = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : 0;

/** Anthropic's raw usage splits cache writes by how long they last; other providers don't say. */
function hourLongWrites(raw: LanguageModelV4Usage['raw']): number {
  const creation = (raw as {cache_creation?: unknown} | undefined)
    ?.cache_creation as {ephemeral_1h_input_tokens?: unknown} | undefined;

  return count(creation?.ephemeral_1h_input_tokens);
}

/** A provider's usage report as the ledger keeps it. Totals a provider leaves out are rebuilt from their parts. */
export function callUsage(u: LanguageModelV4Usage): CallUsage {
  const cacheRead = count(u.inputTokens.cacheRead);
  const cacheWrite = count(u.inputTokens.cacheWrite);
  const input =
    count(u.inputTokens.total) ||
    count(u.inputTokens.noCache) + cacheRead + cacheWrite;

  const noCache =
    u.inputTokens.noCache === undefined
      ? Math.max(input - cacheRead - cacheWrite, 0)
      : count(u.inputTokens.noCache);

  const reasoning = count(u.outputTokens.reasoning);
  const output =
    count(u.outputTokens.total) || count(u.outputTokens.text) + reasoning;

  const write1h = Math.min(hourLongWrites(u.raw), cacheWrite);

  return {
    input,
    noCache,
    cacheRead,
    cacheWrite,
    ...(write1h > 0 ? {cacheWrite1h: write1h} : {}),
    output,
    ...(reasoning > 0 ? {reasoning} : {}),
  };
}

/** The rates a call is charged at: the base ones, overridden by the highest long-context tier its input is over. */
export function ratesFor(
  price: ModelPrice,
  inputTokens: number,
): Omit<ModelPrice, 'tiers'> {
  const {tiers, ...base} = price;
  const tier = tiers?.filter(t => inputTokens > t.above).at(-1);
  if (!tier) return base;
  const {above: _, ...rates} = tier;

  return {...base, ...rates};
}

/**
 * What a call cost in USD, from its usage and models.dev's per-million rates. Tokens with no listed rate are charged at
 * the nearest one (cache tokens at the input rate) and hour-long cache writes at the 5-minute rate, which marks the
 * cost estimated: models.dev lists one cache-write rate, and Anthropic charges hour-long writes twice the input rate.
 * Null without a price.
 */
export function priceCall(
  usage: CallUsage,
  price: ModelPrice | null | undefined,
): CallCost | null {
  if (!price) return null;
  const r = ratesFor(price, usage.input);
  const reasoning = usage.reasoning ?? 0;
  const thinkingRate = r.reasoning !== undefined && reasoning > 0;

  const parts = {
    input: (usage.noCache * r.input) / 1e6,
    cacheRead: (usage.cacheRead * (r.cacheRead ?? r.input)) / 1e6,
    cacheWrite: (usage.cacheWrite * (r.cacheWrite ?? r.input)) / 1e6,
    output: thinkingRate
      ? ((usage.output - reasoning) * r.output + reasoning * r.reasoning!) / 1e6
      : (usage.output * r.output) / 1e6,
  };

  return {
    ...parts,
    total: parts.input + parts.cacheRead + parts.cacheWrite + parts.output,
    estimated:
      (usage.cacheRead > 0 && r.cacheRead === undefined) ||
      (usage.cacheWrite > 0 && r.cacheWrite === undefined) ||
      (usage.cacheWrite1h ?? 0) > 0,
  };
}

/** Sums costs; null only when all are. */
export function addCosts(
  costs: readonly (CallCost | null | undefined)[],
): CallCost | null {
  let sum: CallCost | null = null;

  for (const c of costs) {
    if (!c) continue;
    sum = sum
      ? {
          input: sum.input + c.input,
          cacheRead: sum.cacheRead + c.cacheRead,
          cacheWrite: sum.cacheWrite + c.cacheWrite,
          output: sum.output + c.output,
          total: sum.total + c.total,
          estimated: sum.estimated || c.estimated,
        }
      : {...c};
  }

  return sum;
}

/** Sums usage reports. */
export function addCallUsage(
  a: CallUsage | null | undefined,
  b: CallUsage | null | undefined,
): CallUsage | null {
  if (!a) return b ? {...b} : null;
  if (!b) return {...a};
  const write1h = (a.cacheWrite1h ?? 0) + (b.cacheWrite1h ?? 0);
  const reasoning = (a.reasoning ?? 0) + (b.reasoning ?? 0);

  return {
    input: a.input + b.input,
    noCache: a.noCache + b.noCache,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    ...(write1h > 0 ? {cacheWrite1h: write1h} : {}),
    output: a.output + b.output,
    ...(reasoning > 0 ? {reasoning} : {}),
  };
}

/** A call's usage and cost in the shape thread events carry. */
export function stepUsage(
  usage: CallUsage,
  cost: CallCost | null | undefined,
): StepUsage {
  return {
    inputTokens: usage.input,
    outputTokens: usage.output,
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    ...(usage.reasoning ? {reasoningTokens: usage.reasoning} : {}),
    ...(cost ? {cost: cost.total} : {}),
    ...(cost?.estimated ? {costEstimated: true} : {}),
  };
}
