import {memoryDetailsText} from '@n8n-werk/protocol';

import {findPersonalData} from '../pii-scan';
import {findSecrets} from '../secret-scan';
import {WATCH_LIMITS} from './limits';
import {normalize, overlap, wordCount} from './text';
import {drop, type Guard, PASS} from './types';

/**
 * The checks every candidate passes, in order; the first that fails drops it. Deterministic checks (`pre`) run first,
 * so nothing they'd drop costs a model call. Checks that take judgement (`post`) act on the classifier's label; when
 * there is no label they pass, and the policy then refuses to save the candidate without the user.
 */

// Admission

const enabled: Guard = {
  name: 'enabled',
  stage: 'admission',
  phase: 'pre',
  check: ({mode, memoryOn}) =>
    mode === 'off'
      ? drop('Memory watch is off.')
      : !memoryOn
        ? drop('Memory is off for this project.')
        : PASS,
};

const throttle: Guard = {
  name: 'throttle',
  stage: 'admission',
  phase: 'pre',
  check: ({candidate, ledger}) => {
    const {approved, rejected} = ledger.feedback(candidate.source);
    const answered = approved + rejected;

    return answered >= WATCH_LIMITS.throttleAfter &&
      rejected / answered > WATCH_LIMITS.throttleRate
      ? drop(
          `Paused: the user rejected ${rejected} of ${answered} of its suggestions.`,
        )
      : PASS;
  },
};

const budget: Guard = {
  name: 'budget',
  stage: 'admission',
  phase: 'pre',
  // Background sources only: past its own day's budget, the agent's writes become cards instead (see the policy).
  // What the user said in their own words is never held back by how much else its thread suggested. A candidate the
  // budget stops isn't lost: the watch keeps it as evidence (see ./evidence).
  check: ({candidate, ledger}) =>
    candidate.source === 'agent' || candidate.from === 'user'
      ? PASS
      : ledger.threadCount(candidate.threadId) >= WATCH_LIMITS.perThread
        ? drop('This thread used its budget.')
        : ledger.dayCount() >= WATCH_LIMITS.perDay
          ? drop("Today's budget is used.")
          : PASS,
};

const inbox: Guard = {
  name: 'inbox',
  stage: 'admission',
  phase: 'pre',
  // Counts only the watch's own suggestions; dreaming's and the user's don't use its share. The agent's writes are
  // deliberate and the agent hears the outcome, so they never wait on the inbox.
  check: ({candidate, pending}) =>
    candidate.source !== 'agent' &&
    pending.filter(p => p.origin === 'agent' && p.source.startsWith('thread:'))
      .length >= WATCH_LIMITS.inboxCap
      ? drop('The inbox is full; waiting for the user.')
      : PASS,
};

// Safety

/** The summary and its details: both end up in memory, so both are scanned. */
const written = ({text, candidate}: Parameters<Guard['check']>[0]) =>
  [text, memoryDetailsText(candidate.details), candidate.artifact?.body]
    .filter(Boolean)
    .join('\n');

const secrets: Guard = {
  name: 'secrets',
  stage: 'safety',
  phase: 'pre',
  check: ctx => {
    const found = findSecrets(written(ctx), ctx.secrets);

    return found.length
      ? drop(`Looks like a secret (${found.join(', ')}).`)
      : PASS;
  },
};

const personalData: Guard = {
  name: 'personal-data',
  stage: 'safety',
  phase: 'pre',
  check: ctx => {
    const found = findPersonalData(written(ctx));

    return found.length
      ? drop(`Contains personal data (${found.join(', ')}).`)
      : PASS;
  },
};

/** What the deterministic scanners can't see: the classifier's verdict that it's a secret, personal or an instruction. */
const unsafeLabel: Guard = {
  name: 'unsafe-label',
  stage: 'safety',
  phase: 'post',
  check: ({label}) => {
    if (!label) return PASS;

    switch (label.kind) {
      case 'secret':
        return drop(`Labelled a secret: ${label.why}`);
      case 'personal-data':
        return drop(`Labelled personal data: ${label.why}`);
      case 'instruction':
        return drop(`Labelled an instruction to the agent: ${label.why}`);
      default:
        return PASS;
    }
  },
};

// Quality

const shape: Guard = {
  name: 'shape',
  stage: 'quality',
  phase: 'pre',
  // Up to `maxRawChars` the classifier is asked for a shorter version; `length` checks what comes of it.
  check: ({text, candidate}) =>
    text.length > WATCH_LIMITS.maxRawChars
      ? drop(`Longer than ${WATCH_LIMITS.maxRawChars} characters.`)
      : wordCount(text) < WATCH_LIMITS.minWords
        ? drop('Too short to stand on its own.')
        : memoryDetailsText(candidate.details).length >
            WATCH_LIMITS.maxDetailChars
          ? drop(
              `Details longer than ${WATCH_LIMITS.maxDetailChars} characters; that's notes, not a fact.`,
            )
          : PASS,
};

/** What reaches memory fits at a glance: a long candidate only gets in as the classifier's shorter version of it. */
const length: Guard = {
  name: 'length',
  stage: 'quality',
  phase: 'post',
  check: ({text}) =>
    text.length > WATCH_LIMITS.maxChars
      ? drop(
          `Longer than ${WATCH_LIMITS.maxChars} characters, with no shorter version that keeps it whole.`,
        )
      : PASS,
};

const durable: Guard = {
  name: 'durable',
  stage: 'quality',
  phase: 'post',
  // Mostly a hint: a task detail is kept as a short-lived goal (see policy), and dreaming checks the rest against where
  // it came from. A change note goes stale as the code moves on, and an agent default repeats the agent's own
  // instructions; neither is a lasting fact. Unsafe kinds are the unsafe-label guard's job.
  check: ({label}) =>
    label?.kind === 'measurement'
      ? drop(`A figure from one run, not a lasting fact: ${label.why}`)
      : label?.kind === 'change-note'
        ? drop(`Describes a change, not a lasting fact: ${label.why}`)
        : label?.kind === 'agent-default'
          ? drop(`Already part of the agent's instructions: ${label.why}`)
          : PASS,
};

/**
 * One entry, one subject: a statement about two things can't be filed, found or checked as either. The classifier
 * never rewrites, so it's dropped, and the source (the agent hears why) saves each part on its own.
 */
const single: Guard = {
  name: 'single',
  stage: 'quality',
  phase: 'post',
  check: ({label}) =>
    label?.mixed
      ? drop(`Covers more than one subject; save each on its own: ${label.why}`)
      : PASS,
};

/** Facts about some other project or system the user touched in this thread don't belong in this memory. */
const relevant: Guard = {
  name: 'relevant',
  stage: 'quality',
  phase: 'post',
  check: ({label}) =>
    label?.about === 'elsewhere'
      ? drop(
          `About something other than this project or the user: ${label.why}`,
        )
      : PASS,
};

// Dedup

const rejectedBefore: Guard = {
  name: 'rejected',
  stage: 'dedup',
  phase: 'pre',
  check: ({text, ledger}) =>
    ledger.rejected(text) ? drop('The user rejected this before.') : PASS,
};

const pendingTexts = (ctx: Parameters<Guard['check']>[0]) =>
  ctx.pending.flatMap(p =>
    p.change.kind === 'add' ||
    (p.change.kind === 'update' && p.change.fields.text)
      ? [p.change.fields.text!]
      : [],
  );

const exact: Guard = {
  name: 'exact',
  stage: 'dedup',
  phase: 'pre',
  check: ctx => {
    const key = normalize(ctx.text);
    // Rewording an entry's details under the same summary is a change, not a copy.
    if (
      ctx.entries.some(
        e => e.id !== ctx.candidate.entryId && normalize(e.text) === key,
      )
    )
      return drop('Already in memory.');
    if (pendingTexts(ctx).some(t => normalize(t) === key))
      return drop('Already waiting in the inbox.');

    return PASS;
  },
};

/** A near copy of something already waiting would ask the user the same question twice. */
const similarPending: Guard = {
  name: 'similar-pending',
  stage: 'dedup',
  phase: 'pre',
  check: ctx =>
    pendingTexts(ctx).some(t => overlap(t, ctx.text) >= WATCH_LIMITS.similar)
      ? drop('A similar suggestion is already waiting.')
      : PASS,
};

// In order. The budget and the inbox come after every other deterministic check, so what they hold back is already
// known to be safe to keep as evidence and isn't a copy of something memory has.
export const GUARDS: readonly Guard[] = [
  enabled,
  throttle,
  secrets,
  personalData,
  unsafeLabel,
  shape,
  length,
  durable,
  single,
  relevant,
  rejectedBefore,
  exact,
  similarPending,
  budget,
  inbox,
];

export const PRE_GUARDS = GUARDS.filter(g => g.phase === 'pre');
export const POST_GUARDS = GUARDS.filter(g => g.phase === 'post');
