import {
  type MemoryEntry,
  type MemoryScope,
  type MemoryStore,
} from '@n8n-loop/protocol';
import {generateText, Output} from 'ai';
import {z} from 'zod';

import {errorMessage} from '../../shared/errors.ts';
import {withTimeout} from '../../shared/signal.ts';
import {DAY_MS as DAY} from '../../shared/units.ts';
import {
  LEARNED_LIMITS,
  type LearnedSkills,
  SKILL_NAME,
  type SkillRun,
} from '../../skills/learned.ts';
import {frontmatter} from '../../skills/skills.ts';
import {memoryEntryLine} from '../memory/entry-line.ts';
import {canRecall} from '../memory/long-term.ts';
import type {MemoryModel} from '../memory/types.ts';
import {withUsage} from '../models/usage/meter.ts';
import {CHECK_SYSTEM, CREATE_SYSTEM, IMPROVE_SYSTEM} from './prompts.ts';

/**
 * The daily skill pass over one project's learned skills, run after memory dreaming on the same model. What it decides
 * by counting (roll back a version that does worse than the one before, retire what nobody uses) needs no model; what
 * it decides by reading (fold notes into the steps, check the result against real cases, turn a cluster of memory
 * entries into a new skill) takes a call each. Changes are made directly and recorded as revisions by `dream:<run>`.
 */

/** A skill unused this long, created at least this long ago, is retired. */
const RETIRE_AFTER_MS = 60 * DAY;
/** Uses of a version before it can be judged against the one before. */
const ROLLBACK_MIN_RUNS = 5;
/** Uses of the version before for the comparison to count. */
const ROLLBACK_BASE_RUNS = 3;
/** How much worse a version's success rate must be to roll it back. */
const ROLLBACK_MARGIN = 0.3;
/** Skills improved by the model per pass, so one run's cost stays bounded. */
const MAX_IMPROVE = 5;
/** Memory entries a scope needs before it's worth looking for a procedure among them. */
const CREATE_MIN_ENTRIES = 5;
/** Real cases an update is checked against. */
const MAX_CHECKS = 8;

export interface SkillPassInput {
  store: LearnedSkills;
  model: MemoryModel;
  /** Names the run in each revision, e.g. a date. */
  runId: string;
  /** The project's memory: where notes that are facts go, and where new skills come from. */
  memory?: {store: MemoryStore; scope: MemoryScope};
  /** The other skills the project sees (repo, home, app), so a new one doesn't repeat them. */
  others?: {name: string; description: string}[];
  /** Skips the model's steps: only counting, e.g. when the model can't be called. */
  countOnly?: boolean;
  now?: number;
  signal?: AbortSignal;
}

export interface SkillPassResult {
  /** Changes made. */
  applied: number;
  /** What each change was, for the log. */
  log: string[];
  usage: {inputTokens: number; outputTokens: number};
  calls: number;
}

/** Success rate of a set of uses: the share that ran to the end without the user stepping in. */
const successRate = (runs: readonly SkillRun[]) =>
  runs.length ? runs.filter(r => r.outcome === 'used').length / runs.length : 0;

/**
 * The version to go back to when the current one does clearly worse than the one before it: enough uses of each, and a
 * success rate lower by `ROLLBACK_MARGIN` or more. Undefined to keep it.
 */
export function rollbackTarget(
  runs: readonly SkillRun[],
  current: number,
): number | undefined {
  const now = runs.filter(r => r.version === current);
  if (now.length < ROLLBACK_MIN_RUNS) return undefined;
  const earlier = [
    ...new Set(runs.filter(r => r.version < current).map(r => r.version)),
  ].sort((a, b) => b - a);

  for (const v of earlier) {
    const before = runs.filter(r => r.version === v);
    if (before.length < ROLLBACK_BASE_RUNS) continue;

    return successRate(now) <= successRate(before) - ROLLBACK_MARGIN
      ? v
      : undefined;
  }

  return undefined;
}

const ImproveSchema = z.object({
  update: z.boolean(),
  description: z
    .string()
    .describe('The new description, or empty to keep the current one.'),
  body: z.string().describe('The new body, without frontmatter, or empty.'),
  notes: z.string().describe('The notes that remain, or empty.'),
  facts: z.array(z.string()).max(3),
  reason: z.string().describe('What changed and why, in one sentence.'),
});

const CheckSchema = z.object({
  verdicts: z.array(
    z.object({
      case: z.number().int(),
      verdict: z.enum(['better', 'same', 'worse']),
    }),
  ),
});

const CreateSchema = z.object({
  skills: z
    .array(
      z.object({
        name: z.string(),
        description: z.string(),
        body: z.string(),
        entryIds: z.array(z.string()),
        reason: z.string(),
      }),
    )
    .max(1),
});

/** Runs the pass over one scope's learned skills. Its calls are recorded in the usage ledger as the skills pass's. */
export function skillPass(input: SkillPassInput): Promise<SkillPassResult> {
  return withUsage({feature: 'skills'}, () => runSkillPass(input));
}

async function runSkillPass(input: SkillPassInput): Promise<SkillPassResult> {
  const now = input.now ?? Date.now();
  const actor = `dream:${input.runId}` as const;
  const result: SkillPassResult = {
    applied: 0,
    log: [],
    usage: {inputTokens: 0, outputTokens: 0},
    calls: 0,
  };

  const count = (u: {inputTokens?: number; outputTokens?: number}) => {
    result.calls++;
    result.usage.inputTokens += u.inputTokens ?? 0;
    result.usage.outputTokens += u.outputTokens ?? 0;
  };

  const {store} = input;
  const names = await store.names();
  let improved = 0;

  for (const name of names) {
    const history = await store.history(name);
    const skillHistory = history.filter(r => r.file === 'SKILL.md');
    const created = skillHistory[0]?.at ?? now;
    const runs = await store.runs(name);
    const lastUse = runs.at(-1)?.at ?? 0;

    // Retire: nobody has used it in a long while.
    if (now - created >= RETIRE_AFTER_MS && now - lastUse >= RETIRE_AFTER_MS) {
      await store.remove(name, {
        actor,
        reason: `Not used in ${Math.round(RETIRE_AFTER_MS / DAY)} days.`,
      });

      result.applied++;
      result.log.push(`retired ${name}`);
      continue;
    }

    // Roll back: the current version does clearly worse than the one before.
    const version = await store.version(name);
    const target = rollbackTarget(runs, version);

    if (target !== undefined) {
      const rate = (v: number) =>
        Math.round(successRate(runs.filter(r => r.version === v)) * 100);

      await store.restore(name, target, {
        actor,
        reason: `Version ${version} went well in ${rate(version)}% of uses, version ${target} in ${rate(target)}%.`,
      });

      result.applied++;
      result.log.push(`rolled ${name} back to version ${target}`);
      continue;
    }

    if (input.countOnly || improved >= MAX_IMPROVE) continue;

    // Improve: notes to fold, or uses the user stepped in on since the steps last changed.
    const changedAt = skillHistory.at(-1)?.at ?? 0;
    const notes = (await store.notes(name)).trim();
    const corrected = runs.filter(
      r => r.at > changedAt && r.outcome === 'corrected',
    );

    if (!notes && !corrected.length) continue;
    improved++;

    try {
      const changed = await improve(input, name, notes, runs, changedAt, count);

      if (changed) {
        result.applied += changed;
        result.log.push(`improved ${name}`);
      }
    } catch (err) {
      result.log.push(`could not improve ${name}: ${errorMessage(err)}`);
    }
  }

  if (!input.countOnly && input.memory)
    try {
      const made = await create(input, names, count);
      result.applied += made.length;
      for (const n of made) result.log.push(`created ${n} from memory`);
    } catch (err) {
      result.log.push(`could not look for new skills: ${errorMessage(err)}`);
    }

  return result;
}

async function improve(
  input: SkillPassInput,
  name: string,
  notes: string,
  runs: readonly SkillRun[],
  changedAt: number,
  count: (u: {inputTokens?: number; outputTokens?: number}) => void,
): Promise<number> {
  const {store, model} = input;
  const actor = `dream:${input.runId}` as const;
  const text = (await store.read(name)) ?? '';
  const parsed = frontmatter(text);
  const description = parsed?.fields.description ?? '';
  const body = (parsed?.body ?? text).trim();
  const recent = runs
    .filter(r => r.at > changedAt)
    .slice(-20)
    .map(r => `- ${r.outcome}${r.steer ? `; the user said: ${r.steer}` : ''}`);

  const answer = await generateText({
    model: model.model,
    providerOptions: model.providerOptions,
    system: IMPROVE_SYSTEM,
    prompt: [
      `<skill name="${name}">\ndescription: ${description}\n\n${body}\n</skill>`,
      notes ? `<notes>\n${notes}\n</notes>` : '',
      recent.length
        ? `<uses since the steps last changed>\n${recent.join('\n')}\n</uses>`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n'),
    output: Output.object({name: 'skill_improve', schema: ImproveSchema}),
    temperature: 0.2,
    maxOutputTokens: 6000,
    abortSignal: withTimeout(input.signal, 120_000),
  });

  count(answer.totalUsage);
  const out = answer.output;
  let applied = 0;

  // Facts go to memory whether or not the steps change: they're not the skill's to keep.
  if (input.memory)
    for (const fact of out.facts.map(f => f.trim()).filter(Boolean)) {
      try {
        await input.memory.store.apply(
          input.memory.scope,
          {
            kind: 'add',
            fields: {
              text: fact.slice(0, 140),
              confidence: 'inferred',
              topic: 'skills',
            },
          },
          actor,
          `Moved from the notes on skill ${name}.`,
        );

        applied++;
      } catch {
        // A fact memory refuses (a secret, a duplicate) stays out.
      }
    }

  const newBody = out.body.trim();
  const newDescription = out.description.trim() || description;

  if (
    out.update &&
    newBody &&
    (newBody !== body || newDescription !== description)
  ) {
    const passed = await check(input, name, body, newBody, count);

    if (!passed) return applied;
    await store.writeSkill(
      name,
      {
        description: newDescription.slice(0, LEARNED_LIMITS.descriptionChars),
        body: newBody,
      },
      {actor, reason: out.reason.trim() || 'Folded in notes and corrections.'},
    );

    applied++;
  }

  if (out.update || out.facts.length) {
    const left = out.notes.trim();
    if (left !== notes)
      await store.setNotes(name, left, {
        actor,
        reason: 'Folded into the skill or moved to memory.',
      });
  }

  return applied;
}

/** Whether the new version does at least as well as the old on the skill's real cases. True when there are none. */
async function check(
  input: SkillPassInput,
  name: string,
  before: string,
  after: string,
  count: (u: {inputTokens?: number; outputTokens?: number}) => void,
): Promise<boolean> {
  const evals = (await input.store.evals(name)).slice(-MAX_CHECKS);
  if (!evals.length) return true;

  const answer = await generateText({
    model: input.model.model,
    providerOptions: input.model.providerOptions,
    system: CHECK_SYSTEM,
    prompt: [
      `<old>\n${before}\n</old>`,
      `<new>\n${after}\n</new>`,
      ...evals.map(
        (e, i) =>
          `<case n="${i + 1}" outcome="${e.outcome}">\n${e.task}${e.steer ? `\nThe user stepped in: ${e.steer}` : ''}\n</case>`,
      ),
    ].join('\n\n'),
    output: Output.object({name: 'skill_check', schema: CheckSchema}),
    temperature: 0,
    maxOutputTokens: 1000,
    abortSignal: withTimeout(input.signal, 60_000),
  });

  count(answer.totalUsage);
  const verdicts = answer.output.verdicts.map(v => v.verdict);
  const worse = verdicts.filter(v => v === 'worse').length;
  const better = verdicts.filter(v => v === 'better').length;

  return worse <= better;
}

async function create(
  input: SkillPassInput,
  names: readonly string[],
  count: (u: {inputTokens?: number; outputTokens?: number}) => void,
): Promise<string[]> {
  const {memory, store} = input;
  if (!memory || names.length >= LEARNED_LIMITS.skills) return [];
  const entries: MemoryEntry[] = (
    await memory.store.find({scopes: [memory.scope], limit: 200})
  ).filter(
    e =>
      e.status === 'active' &&
      e.kind !== 'goal' &&
      !e.pinned &&
      !e.supersededBy &&
      canRecall(e),
  );

  if (entries.length < CREATE_MIN_ENTRIES) return [];
  const learned = await Promise.all(
    names.map(async n => {
      const text = (await store.read(n)) ?? '';

      return {
        name: n,
        description: frontmatter(text)?.fields.description ?? '',
      };
    }),
  );

  const existing = [...learned, ...(input.others ?? [])];
  const answer = await generateText({
    model: input.model.model,
    providerOptions: input.model.providerOptions,
    system: CREATE_SYSTEM,
    prompt: [
      `<skills>\n${existing.map(s => `- ${s.name}: ${s.description}`).join('\n') || '(none)'}\n</skills>`,
      `<memory>\n${entries
        .map(
          e =>
            `${memoryEntryLine(e)}${e.artifact ? ` [file ${e.artifact.name}]` : ''}`,
        )
        .join('\n')}\n</memory>`,
    ].join('\n\n'),
    output: Output.object({name: 'skill_create', schema: CreateSchema}),
    temperature: 0.2,
    maxOutputTokens: 4000,
    abortSignal: withTimeout(input.signal, 120_000),
  });

  count(answer.totalUsage);
  const made: string[] = [];
  const taken = new Set(existing.map(s => s.name));
  const byId = new Map(entries.map(e => [e.id, e]));

  for (const s of answer.output.skills) {
    const name = s.name.trim();
    const used = s.entryIds.filter(id => byId.has(id));
    if (!SKILL_NAME.test(name) || taken.has(name) || used.length < 3) continue;
    if (!s.description.trim() || !s.body.trim()) continue;

    await store.writeSkill(
      name,
      {description: s.description, body: s.body},
      {
        actor: `dream:${input.runId}`,
        reason: s.reason.trim() || 'Made from memory entries on one procedure.',
      },
    );

    // Saved files of the entries become the skill's files, so its scripts come along.
    for (const id of used) {
      const artifact = byId.get(id)?.artifact;
      if (!artifact) continue;

      try {
        await store.writeFile(name, artifact.name, artifact.body, {
          actor: `dream:${input.runId}`,
          reason: `From memory entry ${id}.`,
        });
      } catch {
        // A file the store refuses stays with the entry.
      }
    }

    for (const id of used)
      await memory.store
        .apply(
          memory.scope,
          {kind: 'update', entryId: id, fields: {}, status: 'stale'},
          `dream:${input.runId}`,
          `Now part of skill ${name}.`,
        )
        .catch(() => undefined);

    made.push(name);
    taken.add(name);
  }

  return made;
}
