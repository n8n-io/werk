import type {StepUsage} from '@n8n-werk/protocol';
import type {
  ModelPricing,
  ThreadSpend,
} from '@n8n-werk/protocol/host-api/types';

function cacheParts(u: StepUsage) {
  return {
    cacheReadTokens: u.cacheReadTokens,
    cacheWriteTokens: u.cacheWriteTokens,
    uncached: Math.max(
      u.inputTokens - u.cacheReadTokens - u.cacheWriteTokens,
      0,
    ),
  };
}

export interface Cost {
  total: number;
  /** Some tokens had no listed price and were priced at another, so it's a lower bound. */
  estimated: boolean;
  /** Priced now at the thread's model, as the call is from before costs were recorded when calls ran. */
  approximate: boolean;
}

/**
 * A model call's cost in USD: what it was charged when it ran, at the rates of the model that made it. Calls from
 * before costs were recorded are priced at `p`, the thread's model now, and marked approximate; null without either.
 */
export function stepCost(u: StepUsage, p: ModelPricing | null): Cost | null {
  if (u.cost !== undefined)
    return {
      total: u.cost,
      estimated: u.costEstimated ?? false,
      approximate: false,
    };

  return p ? {...priceNow(u, p), approximate: true} : null;
}

function priceNow(u: StepUsage, p: ModelPricing): Omit<Cost, 'approximate'> {
  const {
    cacheReadTokens: read,
    cacheWriteTokens: write,
    uncached,
  } = cacheParts(u);

  const cost = {
    input: (uncached * p.input) / 1e6,
    cacheRead: (read * (p.cacheRead ?? p.input)) / 1e6,
    cacheWrite: (write * (p.cacheWrite ?? p.input)) / 1e6,
    output: (u.outputTokens * p.output) / 1e6,
  };

  return {
    total: cost.input + cost.cacheRead + cost.cacheWrite + cost.output,
    estimated:
      (read > 0 && p.cacheRead === undefined) ||
      (write > 0 && p.cacheWrite === undefined),
  };
}

/** Dollars at a precision that still shows small amounts: $0.0001, $0.083, $2.28. */
export function usd(n: number): string {
  if (n === 0) return '$0';
  if (n < 0.0001) return '<$0.0001';
  if (n < 0.01) return `$${n.toFixed(4)}`;

  return `$${n.toFixed(n < 1 ? 3 : 2)}`;
}

/**
 * What a run of model calls cost in USD (see `stepCost`), or null when none of them can be priced. Calls that can't be
 * priced add nothing.
 */
export function totalCost(
  steps: readonly StepUsage[],
  p: ModelPricing | null,
): number | null {
  let total: number | null = null;

  for (const u of steps) {
    const c = stepCost(u, p);
    if (c) total = (total ?? 0) + c.total;
  }

  return total;
}

/** Plain-language note explaining that a subscription cost is a pay-as-you-go estimate, not an extra charge. */
export function subscriptionCostNote(
  total: number,
  planCost: number,
): string | null {
  if (planCost <= 0) return null;
  if (planCost >= total - 1e-9)
    return "Estimated from pay-as-you-go prices. Included in your subscription, so it doesn't cost you extra.";

  return `${usdCents(planCost)} of this is estimated from pay-as-you-go prices and included in your subscription, so it doesn't cost you extra.`;
}

/** True when any priced call in `steps` ran on a subscription plan. */
export function hasSubscriptionCost(steps: readonly StepUsage[]): boolean {
  return steps.some(s => s.subscription && s.cost !== undefined);
}

/** A cost tag's tooltip for `steps`: explains in plain language when calls ran on a subscription plan. */
export function costLabel(steps: readonly StepUsage[], label: string): string {
  const plan = steps.filter(s => s.subscription && s.cost !== undefined);
  if (plan.length === 0) return label;
  const priced = steps.filter(s => s.cost !== undefined);
  if (plan.length === priced.length)
    return `${label}. Estimated from pay-as-you-go prices — included in your subscription, so it doesn't cost you extra.`;
  const planUsd = plan.reduce((n, s) => n + (s.cost ?? 0), 0);

  return `${label}. ${usdCents(planUsd)} of this is estimated from pay-as-you-go prices and included in your subscription, so it doesn't cost you extra.`;
}

/** A thread's spend in USD, to show; undefined when it has made no calls with prices. */
export function threadCost(spend: ThreadSpend | null): number | undefined {
  return spend && spend.calls > spend.unpriced ? spend.cost : undefined;
}

/** Dollars rounded to cents, for compact labels: $0.08, $2.28, $1,367.91. Amounts under a cent read "<$0.01". */
export function usdCents(n: number): string {
  if (n > 0 && n < 0.005) return '<$0.01';

  return `$${n.toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2})}`;
}
