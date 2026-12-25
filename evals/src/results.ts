import {z} from 'zod';

import {AttemptMetrics, ChangeSize} from './metrics.ts';

export const SCHEMA_VERSION = 3;

const Check = z.object({
  name: z.string(),
  pass: z.boolean(),
  /** A failed required check fails the attempt; the others are reported only. */
  required: z.boolean(),
  detail: z.string().optional(),
});

export type Check = z.infer<typeof Check>;

export const AttemptResult = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  caseId: z.string(),
  fingerprint: z.string(),
  model: z.string(),
  /** The reasoning effort Loop ran at, from its own report; null when the model has none or Loop never started. */
  effort: z.string().nullable().optional(),
  agent: z.enum(['loop', 'oracle', 'nop']),
  attempt: z.number().int().min(1),
  pass: z.boolean(),
  /** Set when the attempt never produced a verdict, and why: the harness failed, or the budget ran out. */
  error: z.string().optional(),
  checks: z.array(Check),
  tests: z
    .object({
      passed: z.number().int(),
      failed: z.number().int(),
      failures: z.array(z.string()),
    })
    .optional(),
  exitCode: z.number().int().nullable(),
  status: z.string().nullable(),
  finalText: z.string().nullable(),
  durationMs: z.number().int(),
  /** Unpacking the repo and running the case's setup, before the agent started. */
  prepMs: z.number().int().optional(),
  costUsd: z.number().nullable(),
  /** Model calls whose cost Loop didn't know; when above 0, costUsd counts only the rest. */
  unpricedCalls: z.number().int(),
  modelCalls: z.number().int(),
  changedFiles: z.array(z.string()),
  /** Where the time went, and how much the agent did. Absent for oracle and nop attempts. */
  metrics: AttemptMetrics.optional(),
  /** The size of the agent's change, and of the real fix (hidden tests left out of both) to compare it with. */
  change: ChangeSize.optional(),
  reference: ChangeSize.optional(),
});

export type AttemptResult = z.infer<typeof AttemptResult>;

export const RunSummary = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  label: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  /** The Loop commit under test, and whether its checkout had uncommitted changes. */
  loop: z.object({commit: z.string(), dirty: z.boolean(), cli: z.string()}),
  judge: z.string(),
  totals: z.object({
    attempts: z.number().int(),
    passed: z.number().int(),
    errors: z.number().int(),
    skipped: z.number().int(),
    costUsd: z.number(),
  }),
  results: z.array(
    z.object({
      caseId: z.string(),
      fingerprint: z.string(),
      model: z.string(),
      agent: z.string(),
      attempts: z.number().int(),
      passes: z.number().int(),
      errors: z.number().int(),
      medianMs: z.number().nullable(),
      medianLlmWaitMs: z.number().nullable(),
      medianModelTurns: z.number().nullable(),
      /** Spent on Loop's own calls (memory observer…), included in costUsd. */
      backgroundCostUsd: z.number(),
      slowToolCalls: z.number().int(),
      medianToolCalls: z.number().nullable(),
      /** Median lines added plus removed, against the real fix's. */
      medianLinesChanged: z.number().nullable(),
      referenceLinesChanged: z.number().nullable(),
      costUsd: z.number(),
    }),
  ),
});

export type RunSummary = z.infer<typeof RunSummary>;
