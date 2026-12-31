import {types} from 'node:util';

import {safeSlice} from '../../../../shared/text.ts';
import {fitsScriptStateBudget} from './worker-runner.ts';

export const INLINE_OUTPUT_BUDGET = 24_000;
export const MAX_OUTPUT_CHARS = 32_000;

const COMPACT_RESULT_TARGET = 18_000;
const MIN_LEAF_BUDGET = 120;
const MAX_DEPTH = 8;

/** Normalizes arbitrary JS values for safe JSON serialization (handles cycles, VM-realm objects, BigInt, Buffer, Error, Map, Set). */
function normalizeForJson(v: unknown, stack: Set<object>): unknown {
  if (
    v === null ||
    v === undefined ||
    typeof v === 'boolean' ||
    typeof v === 'number' ||
    typeof v === 'string'
  ) {
    return v;
  }

  if (typeof v === 'bigint') return `${v}n`;
  if (typeof v === 'symbol' || typeof v === 'function') return String(v);
  if (typeof v !== 'object') return String(v);

  if (stack.has(v)) return '[Circular]';

  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(v)) {
    return `[Buffer ${v.byteLength} bytes]`;
  }

  if (types.isArrayBufferView(v)) {
    const name = v.constructor?.name || 'TypedArray';

    return `[${name} ${v.byteLength} bytes]`;
  }

  if (types.isDate(v)) {
    try {
      return Date.prototype.toISOString.call(v);
    } catch {
      return String(v);
    }
  }

  if (types.isRegExp(v)) {
    return RegExp.prototype.toString.call(v);
  }

  if (types.isNativeError(v)) {
    return {
      name: v.name,
      message: v.message,
      ...(v.stack ? {stack: v.stack} : {}),
    };
  }

  stack.add(v);

  try {
    if (types.isMap(v)) {
      const obj: Record<string, unknown> = {};
      for (const [k, mv] of v.entries())
        obj[String(k)] = normalizeForJson(mv, stack);

      return obj;
    }

    if (types.isSet(v)) {
      return [...v.values()].map(sv => normalizeForJson(sv, stack));
    }

    if (typeof (v as {toJSON?: unknown}).toJSON === 'function') {
      try {
        return normalizeForJson((v as {toJSON: () => unknown}).toJSON(), stack);
      } catch {
        // Fall through to plain object normalization.
      }
    }

    if (Array.isArray(v)) {
      return v.map(item => normalizeForJson(item, stack));
    }

    const out: Record<string, unknown> = {};

    for (const [k, ov] of Object.entries(v as Record<string, unknown>)) {
      out[k] = normalizeForJson(ov, stack);
    }

    return out;
  } finally {
    stack.delete(v);
  }
}

export function safeStringify(value: unknown): string {
  try {
    const s = JSON.stringify(normalizeForJson(value, new Set()));

    return s === undefined ? String(value) : s;
  } catch {
    return String(value);
  }
}

function approxJsonSize(value: unknown): number {
  return safeStringify(value).length;
}

function clipString(text: string, budget: number, refHint?: string): string {
  if (text.length <= budget) return text;
  const lineCount = text.split('\n').length;
  const where = refHint ? `; ${refHint}` : '';
  const notice = `... [clipped ${text.length} chars (${lineCount} lines)${where}] ...`;
  const avail = Math.max(24, budget - notice.length - 4);

  if (avail < 320) {
    return `${safeSlice(text, 0, avail)}\n${notice}`;
  }

  const headLen = Math.floor(avail * 0.78);
  const tailLen = avail - headLen;

  return `${safeSlice(text, 0, headLen)}\n${notice}\n${safeSlice(text, text.length - tailLen)}`;
}

function compactNormalized(
  value: unknown,
  budgetChars: number,
  refHint: string | undefined,
  depth = 0,
): unknown {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'number'
  ) {
    return value;
  }

  if (typeof value === 'string') {
    return clipString(value, Math.max(MIN_LEAF_BUDGET, budgetChars), refHint);
  }

  if (typeof value !== 'object') {
    return clipString(
      String(value),
      Math.max(MIN_LEAF_BUDGET, budgetChars),
      refHint,
    );
  }

  if (approxJsonSize(value) <= budgetChars) {
    return value;
  }

  if (depth >= MAX_DEPTH) {
    return clipString(
      safeStringify(value),
      Math.max(MIN_LEAF_BUDGET, budgetChars),
      refHint,
    );
  }

  if (Array.isArray(value)) {
    const out: unknown[] = [];
    let used = 2;
    const maxPerItem = Math.max(
      MIN_LEAF_BUDGET,
      Math.floor(budgetChars / Math.min(value.length, 6)),
    );

    for (let i = 0; i < value.length; i++) {
      const remaining = budgetChars - used - 80;

      if (remaining <= MIN_LEAF_BUDGET && out.length > 0) {
        const omitted = value.length - i;
        const where = refHint ? `; ${refHint}` : '';
        out.push(
          `... [${omitted} more item${omitted === 1 ? '' : 's'} omitted${where}]`,
        );

        break;
      }

      const itemBudget = Math.min(
        maxPerItem,
        Math.max(MIN_LEAF_BUDGET, remaining),
      );

      const compacted = compactNormalized(
        value[i],
        itemBudget,
        refHint,
        depth + 1,
      );

      used += approxJsonSize(compacted) + 1;
      out.push(compacted);
    }

    return out;
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return {};

  const out: Record<string, unknown> = {};
  const minAllKeysCost = entries.reduce(
    (sum, [k]) => sum + k.length + 5 + MIN_LEAF_BUDGET,
    2,
  );

  if (minAllKeysCost > budgetChars) {
    let used = 2;
    const avgBudget = Math.max(
      MIN_LEAF_BUDGET,
      Math.floor(budgetChars / Math.min(entries.length, 16)),
    );

    for (let i = 0; i < entries.length; i++) {
      const [k, v] = entries[i]!;
      const remaining = budgetChars - used - 100;

      if (remaining <= k.length + 40 && i > 0) {
        const omitted = entries.length - i;
        const where = refHint ? `; ${refHint}` : '';
        out['...'] =
          `[${omitted} more key${omitted === 1 ? '' : 's'} omitted${where}]`;

        break;
      }

      const itemBudget = Math.max(
        40,
        Math.min(avgBudget, remaining - k.length - 5),
      );

      const compacted = compactNormalized(v, itemBudget, refHint, depth + 1);
      used += k.length + 5 + approxJsonSize(compacted);
      out[k] = compacted;
    }

    return out;
  }

  const measured = entries.map(([k, v]) => ({
    key: k,
    value: v,
    size: approxJsonSize(v),
  }));

  const keyOverhead = entries.reduce((sum, [k]) => sum + k.length + 5, 2);
  const valueBudget = Math.max(MIN_LEAF_BUDGET, budgetChars - keyOverhead);
  const equalShare = Math.floor(valueBudget / entries.length);
  const small = measured.filter(e => e.size <= equalShare);
  const large = measured.filter(e => e.size > equalShare);
  const usedBySmall = small.reduce((sum, e) => sum + e.size, 0);
  const shareForLarge =
    large.length > 0
      ? Math.max(
          MIN_LEAF_BUDGET,
          Math.floor((valueBudget - usedBySmall) / large.length),
        )
      : equalShare;

  for (const entry of measured) {
    out[entry.key] =
      entry.size <= equalShare
        ? entry.value
        : compactNormalized(entry.value, shareForLarge, refHint, depth + 1);
  }

  return out;
}

interface BudgetedPayloadInput {
  result: unknown;
  backgroundJobs?: unknown[];
  failedEdits?: unknown[];
  logs?: string[];
  meta: {calls: number; durationMs: number; hint?: string};
}

function describeValueShape(val: unknown): string {
  if (typeof val === 'string') {
    const lines = val ? val.split('\n').length : 0;

    return `${val.length} chars, ${lines} lines`;
  }

  if (Array.isArray(val)) return `Array(${val.length})`;

  if (val && typeof val === 'object') {
    return `Object(${Object.keys(val as Record<string, unknown>).length} keys)`;
  }

  return typeof val;
}

function summarizeStateLast(
  val: unknown,
): string | Record<string, string> | undefined {
  if (typeof val === 'string' || Array.isArray(val)) {
    return describeValueShape(val);
  }

  if (val && typeof val === 'object') {
    const entries = Object.entries(val as Record<string, unknown>);
    if (!entries.length) return undefined;
    const out: Record<string, string> = {};

    for (const [k, v] of entries.slice(0, 12)) {
      out[k] = describeValueShape(v);
    }

    if (entries.length > 12) {
      out['…'] = `+${entries.length - 12} more keys`;
    }

    return out;
  }

  return undefined;
}

/** Serializes a script payload, compacting oversized fields structurally within `budgetChars` and storing the unclipped result in `state._last`. */
export function formatBudgetedScriptOutput(
  input: BudgetedPayloadInput,
  sessionState?: Record<string, unknown>,
  budgetChars = INLINE_OUTPUT_BUDGET,
  compactTarget = COMPACT_RESULT_TARGET,
): {rawText: string; previewText?: string} {
  const normalizedResult = normalizeForJson(input.result, new Set());
  const normalizedBgJobs = input.backgroundJobs?.length
    ? (normalizeForJson(input.backgroundJobs, new Set()) as unknown[])
    : undefined;

  const normalizedFailedEdits = input.failedEdits?.length
    ? (normalizeForJson(input.failedEdits, new Set()) as unknown[])
    : undefined;

  const basePayload = {
    result: normalizedResult,
    ...(normalizedBgJobs?.length ? {backgroundJobs: normalizedBgJobs} : {}),
    ...(normalizedFailedEdits?.length
      ? {failedEdits: normalizedFailedEdits}
      : {}),
    ...(input.logs?.length ? {logs: input.logs} : {}),
    meta: input.meta,
  };

  const raw = safeStringify(basePayload);

  if (raw.length <= budgetChars) {
    return {rawText: raw};
  }

  let savedInState = false;

  if (sessionState && input.result !== undefined) {
    const projected: Record<string, unknown> = Object.assign(
      Object.create(null) as Record<string, unknown>,
      sessionState,
      {_last: input.result},
    );

    if (fitsScriptStateBudget(projected)) {
      sessionState._last = input.result;
      savedInState = true;
    }
  }

  const stateLastShape = savedInState
    ? summarizeStateLast(normalizedResult)
    : undefined;

  const resultHint = savedInState
    ? 'full value in state._last — slice state._last instead of re-reading'
    : 'see saved output file';

  const fileHint = 'see saved output file';
  const maxPreviewChars = Math.min(budgetChars, MAX_OUTPUT_CHARS);
  const initialResultBudget = Math.min(
    compactTarget,
    Math.max(1_000, maxPreviewChars - 2_000),
  );

  const buildCompacted = (
    resVal: unknown,
    curBgJobs?: unknown,
    curFailedEdits?: unknown,
    curLogs?: unknown,
  ) =>
    safeStringify({
      result: resVal,
      ...(curBgJobs !== undefined ? {backgroundJobs: curBgJobs} : {}),
      ...(curFailedEdits !== undefined ? {failedEdits: curFailedEdits} : {}),
      ...(curLogs !== undefined ? {logs: curLogs} : {}),
      meta: {
        ...input.meta,
        ...(normalizedFailedEdits?.length
          ? {failedEditsCount: normalizedFailedEdits.length}
          : {}),
        truncated: {
          originalChars: raw.length,
          ...(savedInState
            ? {
                savedInState: 'state._last',
                ...(stateLastShape !== undefined ? {stateLastShape} : {}),
              }
            : {}),
        },
      },
    });

  let curBgJobs: unknown = normalizedBgJobs;
  let curFailedEdits: unknown = normalizedFailedEdits;
  let curLogs: unknown = input.logs?.length ? input.logs : undefined;

  const compactedResult = compactNormalized(
    normalizedResult,
    initialResultBudget,
    resultHint,
  );

  let text = buildCompacted(
    compactedResult,
    curBgJobs,
    curFailedEdits,
    curLogs,
  );

  if (text.length > maxPreviewChars) {
    const sideBudget = Math.max(600, Math.floor(maxPreviewChars / 5));

    if (input.logs?.length) {
      const tail = input.logs.slice(-15).map(l => clipString(l, 300, fileHint));
      curLogs = compactNormalized(tail, sideBudget, fileHint);
    }

    if (normalizedFailedEdits?.length) {
      curFailedEdits = compactNormalized(
        normalizedFailedEdits,
        sideBudget,
        fileHint,
      );
    }

    if (normalizedBgJobs?.length) {
      curBgJobs = compactNormalized(normalizedBgJobs, sideBudget, fileHint);
    }

    const sideOverhead = buildCompacted(
      null,
      curBgJobs,
      curFailedEdits,
      curLogs,
    ).length;

    const remResultBudget = Math.max(400, maxPreviewChars - sideOverhead - 120);
    const reCompactedResult = compactNormalized(
      normalizedResult,
      remResultBudget,
      resultHint,
    );

    text = buildCompacted(
      reCompactedResult,
      curBgJobs,
      curFailedEdits,
      curLogs,
    );
  }

  // Hard final ceiling: summarize oversized side fields and bound result so previewText is ALWAYS valid JSON <= maxPreviewChars.
  if (text.length > maxPreviewChars) {
    if (normalizedBgJobs?.length) {
      curBgJobs = [
        `... [${normalizedBgJobs.length} background job(s) omitted; ${fileHint}]`,
      ];
    }

    if (normalizedFailedEdits?.length) {
      curFailedEdits = [
        `... [${normalizedFailedEdits.length} failed edit(s) omitted; ${fileHint}]`,
      ];
    }

    if (input.logs?.length) {
      curLogs = [`... [${input.logs.length} log line(s) omitted; ${fileHint}]`];
    }

    const shellOverhead = buildCompacted(
      '',
      curBgJobs,
      curFailedEdits,
      curLogs,
    ).length;

    const rem = Math.max(120, maxPreviewChars - shellOverhead - 32);
    text = buildCompacted(
      clipString(safeStringify(compactedResult), rem, resultHint),
      curBgJobs,
      curFailedEdits,
      curLogs,
    );
  }

  if (text.length > maxPreviewChars) {
    const serialized = safeStringify(compactedResult);
    const bareOverhead = buildCompacted(
      '',
      undefined,
      undefined,
      undefined,
    ).length;

    let rem = Math.max(64, maxPreviewChars - bareOverhead - 32);

    while (rem >= 64) {
      text = buildCompacted(
        clipString(serialized, rem, resultHint),
        undefined,
        undefined,
        undefined,
      );

      if (text.length <= maxPreviewChars) break;
      rem = Math.floor(rem / 2);
    }

    if (text.length > maxPreviewChars) {
      text = buildCompacted(
        `[result omitted; ${resultHint}]`,
        undefined,
        undefined,
        undefined,
      );
    }
  }

  return {rawText: raw, previewText: text};
}
