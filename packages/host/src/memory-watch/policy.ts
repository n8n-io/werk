import {checkRules} from '@n8n-werk/core';
import {
  GOAL_DAYS,
  isOutsideSource,
  type MemoryChange,
  type MemoryDetail,
  type MemoryEntry,
  type MemoryEvidence,
  type MemoryScope,
  type PermissionRule,
} from '@n8n-werk/protocol';

import type {ProjectMemoryScopes} from '../memory/long-term-memory';
import {WATCH_LIMITS} from './limits';
import {overlap} from './text';
import type {GuardContext} from './types';

/**
 * What a candidate that passed every guard becomes. The invariants, which no rule or source can lift:
 *   - it only ever adds an entry or updates one; it never removes anything;
 *   - it never touches a pinned entry, or one that already has a change waiting;
 *   - it never saves to the user's own memory without the user, except when the user chose to let memory save without
 *     asking and either the agent writes it in a thread the user watches, the user said it, or several conversations
 *     showed it (kept marked as inferred, and undone like any other change);
 *   - it never saves without the user unless the classifier labelled it. A project's memory saves directly (every
 *     change can be undone from its history) unless the user asked to see changes first and no rule allows it.
 */

/** How each source knows what it suggests, recorded on the entry so dreaming can check it later. */
const EVIDENCE: Record<
  GuardContext['candidate']['source'],
  MemoryEvidence['kind']
> = {
  agent: 'other',
  observer: 'transcript',
  'idle-review': 'transcript',
  redirection: 'user-said',
  'fail-pass': 'command-passed',
};

export type Plan =
  | {kind: 'drop'; why: string}
  | {
      kind: 'propose';
      scope: MemoryScope;
      change: MemoryChange;
      autoSave: boolean;
      why: string;
    };

export interface PolicyInput {
  ctx: GuardContext;
  scopes: ProjectMemoryScopes;
  rules: readonly PermissionRule[];
  /** The user lets the agent's own memory writes save without asking. */
  agentSavesFreely?: boolean;
}

/**
 * The entry the candidate changes: the one the source named, else the classifier's pick, else the closest by
 * wording (also when the classifier ran but found none, so a near copy it missed still updates instead of adding).
 */
export function restates(ctx: GuardContext): MemoryEntry | undefined {
  const active = ctx.entries.filter(e => e.status === 'active');
  if (ctx.candidate.entryId)
    return active.find(e => e.id === ctx.candidate.entryId);

  // The classifier's pick: the entry it restates, says more about, or disagrees with.
  const named =
    ctx.label?.sameAs ?? ctx.label?.refines ?? ctx.label?.contradicts;

  if (named) {
    const picked = active.find(e => e.id === named);
    if (picked) return picked;
  }

  let best: MemoryEntry | undefined;
  let score: number = WATCH_LIMITS.similar;

  for (const e of active) {
    const s = overlap(e.text, ctx.text);

    if (s >= score) {
      best = e;
      score = s;
    }
  }

  return best;
}

/** An entry's details with the candidate's on top, by key, so restating a fact never loses what was known. */
function mergeDetails(
  had: readonly MemoryDetail[] | undefined,
  add: readonly MemoryDetail[],
): MemoryDetail[] {
  const byKey = new Map((had ?? []).map(d => [d.key, d]));
  for (const d of add) byKey.set(d.key, d);

  return [...byKey.values()];
}

export function plan({
  ctx,
  scopes,
  rules,
  agentSavesFreely,
}: PolicyInput): Plan {
  const {candidate, text, label} = ctx;
  if (candidate.entryId && !restates(ctx))
    return {kind: 'drop', why: 'The entry to change is gone.'};

  const near = restates(ctx);
  const busy = new Set(
    ctx.pending.flatMap(p => ('entryId' in p.change ? [p.change.entryId] : [])),
  );

  // The classifier's view of who it's about wins over the source's guess, but not over the user's own word: the
  // agent saving what the user just said ("in every project from now on") heard where it belongs, and the
  // classifier only sees one line of it.
  const userChose = candidate.source === 'agent' && candidate.from === 'user';
  const labelled =
    !userChose &&
    (label?.about === 'user' ||
      label?.about === 'workspace' ||
      (label?.about === 'system' && label.system))
      ? label!.about
      : undefined;

  // A task detail is worth keeping while the work lasts: as a goal, which expires on its own.
  const goal = label?.kind === 'task-detail';
  const meant = labelled ?? candidate.scope;
  // A preference the classifier couldn't call lasting may be a choice about this task: the user says which. The
  // agent's own writes are deliberate and made where the user watches, so they're left to the agent.
  const unsure =
    candidate.source !== 'agent' &&
    label?.kind === 'preference' &&
    meant === 'user' &&
    !label.lasting;

  // Work in progress belongs to the project it is in, even worded as what the user wants ("wants the panel to show
  // a preview"): in the user's own memory it would follow them into every other project.
  const about = goal && meant === 'user' ? 'project' : meant;
  const system =
    about === 'system'
      ? labelled === 'system'
        ? label!.system
        : candidate.system
      : undefined;

  if (about === 'system' && !system)
    return {
      kind: 'drop',
      why: 'About an outside system, but which one is unclear.',
    };

  let scope: MemoryScope =
    about === 'user'
      ? {kind: 'user'}
      : about === 'system'
        ? {kind: 'system', name: system!}
        : scopes.project;

  const moved =
    about !== candidate.scope ||
    (about === 'system' && !!candidate.system && candidate.system !== system);

  // Text from an MCP server or a web page could be anyone's.
  const outside = isOutsideSource(candidate.from);

  // The source's topic wins; else the classifier's, for new entries only, so an update never moves an entry.
  const topic = candidate.topic ?? (near ? undefined : label?.topic);
  // When it applies, for recall: the classifier's words, kept unless the entry already has its own.
  const cues = near?.cues?.length ? undefined : label?.cues;
  // The moments it applies at, so it's brought up then whatever the words; kept unless the entry has its own.
  const when = near?.when?.length ? undefined : label?.when;
  // Seen in enough conversations to be more than one thread's guess.
  const repeated = (ctx.threads ?? 0) >= WATCH_LIMITS.repeatThreads;
  const extra = {
    ...(topic && {topic}),
    ...(cues?.length && {cues}),
    ...(when?.length && {when}),
    ...(candidate.artifact && {artifact: candidate.artifact}),
    ...(goal && {
      kind: 'goal' as const,
      expires: Date.now() + GOAL_DAYS * 24 * 60 * 60_000,
    }),
  };

  let change: MemoryChange;

  if (near) {
    if (near.pinned) return {kind: 'drop', why: 'Would change a pinned entry.'};
    if (busy.has(near.id))
      return {kind: 'drop', why: 'That entry already has a change waiting.'};
    scope = near.scope;
    change = {
      kind: 'update',
      entryId: near.id,
      fields: {
        text,
        ...extra,
        ...(candidate.details?.length && {
          details: mergeDetails(near.details, candidate.details),
        }),
      },
    };
  } else
    change = {
      kind: 'add',
      fields: {
        text,
        confidence: candidate.confidence,
        evidence: {
          kind: candidate.from?.startsWith('file:')
            ? 'file-read'
            : EVIDENCE[candidate.source],
          note: `${candidate.reason}${repeated ? ` Seen in ${ctx.threads} conversations.` : ''}`.slice(
            0,
            200,
          ),
          ...(candidate.from && {from: candidate.from.slice(0, 300)}),
          ...(candidate.turn && {turn: candidate.turn}),
        },
        ...extra,
        ...(candidate.details?.length && {details: [...candidate.details]}),
      },
    };

  const ruleAllows =
    checkRules(rules, {
      kind: 'app',
      proposal: {
        domain: 'memory',
        scope,
        change,
        origin: outside ? 'tool' : 'agent',
        reason: candidate.reason,
      },
    }) === 'allow';

  // Past its day's budget the agent still writes, but every write waits for the user.
  const agentOverBudget =
    candidate.source === 'agent' &&
    ctx.ledger.agentDayCount() >= WATCH_LIMITS.agentPerDay;

  const byAgent = candidate.source === 'agent' && agentSavesFreely === true;
  // Moving a fact to another memory than the source chose is a judgement the user should see. Text from outside
  // never reaches the user's own memory without them.
  const projectSaves =
    scope.kind !== 'user' && (agentSavesFreely === true || ruleAllows);

  // A preference guessed from one thread may be a one-off request; the user confirms it before it shapes every thread.
  const guessedPreference =
    label?.kind === 'preference' &&
    candidate.confidence === 'inferred' &&
    !near &&
    !repeated;

  // What the user keeps showing across conversations is theirs, even unsaid: saved like their own words when they
  // let memory save freely. Never text from outside, and never when the classifier filed it somewhere the source
  // didn't.
  const shownAgain =
    repeated &&
    candidate.source !== 'agent' &&
    scope.kind === 'user' &&
    agentSavesFreely === true &&
    !outside &&
    !moved;

  // The user's own words carry the most weight: when they let the agent save freely, what they said saves straight
  // away, to their own memory too. Text from tools never counts as the user's.
  const userSaid =
    candidate.from === 'user' &&
    candidate.confidence === 'observed' &&
    agentSavesFreely === true;

  // Replacing an entry with one that says otherwise changes what the agent does: the user decides which holds.
  const contradicts = !!near && label?.contradicts === near.id;

  const autoSave =
    label !== undefined &&
    !guessedPreference &&
    !contradicts &&
    !(unsure && !shownAgain) &&
    !agentOverBudget &&
    (projectSaves ||
      userSaid ||
      shownAgain ||
      (byAgent && !moved && !(outside && scope.kind === 'user')));

  const why = autoSave
    ? userSaid
      ? 'The user said it.'
      : shownAgain
        ? `Shown in ${ctx.threads} conversations; it can be undone.`
        : projectSaves
          ? ruleAllows
            ? 'A saved rule allows it.'
            : scope.kind === 'system'
              ? `Saved to ${scope.name}'s shared memory; it can be undone.`
              : "Saved to the project's memory; it can be undone."
          : 'The user lets the agent save memory without asking.'
    : agentOverBudget
      ? `Past today's ${WATCH_LIMITS.agentPerDay} agent saves; needs the user.`
      : !label
        ? 'Not labelled by the classifier; needs the user.'
        : contradicts
          ? 'Says otherwise than an entry memory has; needs the user.'
          : guessedPreference
            ? 'A preference inferred from one thread; needs the user.'
            : unsure && !shownAgain
              ? 'May be a choice about this task rather than a lasting preference; needs the user.'
              : moved
                ? `Belongs in ${about === 'user' ? "the user's own" : about === 'system' ? `${system}'s shared` : "the project's"} memory; needs the user.`
                : scope.kind === 'user'
                  ? "The user's own memory always needs the user."
                  : near
                    ? 'Updates a similar entry; needs the user.'
                    : 'Needs the user.';

  return {kind: 'propose', scope, change, autoSave, why};
}
