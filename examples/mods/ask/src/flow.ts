/** What was picked so far and what that sends. No page here, so the tests can run it. */
import type {
  WerkQuestion,
  WerkQuestionItem,
  WerkQuestionOption,
} from '../../../../packages/host/skills/mod-author/werk';

export interface Given {
  /** Labels of the options picked. */
  picked: string[];
  /** The user's own words; present, even empty, once they chose to write. */
  own?: string;
  /** Left out on purpose. */
  skipped?: boolean;
}

export interface Draft {
  thread: string;
  /** The question on screen; `questions.length` is the summary. */
  step: number;
  given: Record<string, Given>;
  /** Put away: the user answers on the app's card. */
  away?: boolean;
  /** When it last changed, to drop the oldest. */
  at: number;
}

export const MAX_DRAFTS = 30;
const MAX_DRAFT_CHARS = 400_000;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export const nothing = (): Given => ({picked: []});

/** The recommended option first, the others in the agent's order. */
export const optionsOf = (item: WerkQuestionItem): WerkQuestionOption[] => [
  ...item.options.filter(o => o.recommended),
  ...item.options.filter(o => !o.recommended),
];

/** Whether there's a summary to look over before sending. */
export const hasSummary = (q: WerkQuestion): boolean => q.questions.length > 1;

export const lastStep = (q: WerkQuestion): number =>
  hasSummary(q) ? q.questions.length : 0;

/** A draft for `q`: what was stored, as far as it still fits, else an empty one. */
export function draftFor(
  q: WerkQuestion,
  stored: Draft | undefined,
  now: number,
): Draft {
  const given: Record<string, Given> = {};

  for (const item of q.questions) {
    const before = stored?.given?.[item.id];
    const labels = item.options.map(o => o.label);

    if (before) {
      given[item.id] = {
        picked: (before.picked ?? []).filter(l => labels.includes(l)),
        ...(typeof before.own === 'string' ? {own: before.own} : {}),
        ...(before.skipped ? {skipped: true} : {}),
      };
    } else if (item.type === 'text' && item.default) {
      given[item.id] = {picked: [], own: item.default};
    } else given[item.id] = nothing();
  }

  return {
    thread: q.thread,
    step: Math.max(0, Math.min(lastStep(q), stored?.step ?? 0)),
    given,
    ...(stored?.away ? {away: true} : {}),
    at: stored?.at ?? now,
  };
}

/** Picks an option, or takes it back where several may be picked. */
export function pick(
  item: WerkQuestionItem,
  given: Given,
  label: string,
): Given {
  if (!item.multiple) return {picked: [label]};
  const on = !given.picked.includes(label);

  return {
    // In the options' order, whatever order they were picked in.
    picked: item.options
      .map(o => o.label)
      .filter(l => (l === label ? on : given.picked.includes(l))),
    ...(given.own === undefined ? {} : {own: given.own}),
  };
}

/** Chooses to answer in one's own words, or, where several may be picked, takes that back. */
export function writeOwn(item: WerkQuestionItem, given: Given): Given {
  if (!item.multiple) return {picked: [], own: given.own ?? ''};

  return given.own === undefined
    ? {picked: given.picked, own: ''}
    : {picked: given.picked};
}

/** What `werk.questions.answer` takes for one question; undefined when it's left out. */
export function valueOf(
  item: WerkQuestionItem,
  given: Given,
): string | string[] | undefined {
  if (given.skipped) return undefined;
  const own = given.own?.trim();

  if (item.multiple) {
    const all = [...given.picked, ...(own ? [own] : [])];

    return all.length ? all : undefined;
  }

  if (item.type === 'text' || given.own !== undefined) return own || undefined;

  return given.picked[0];
}

export function answersOf(
  q: WerkQuestion,
  draft: Draft,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};

  for (const item of q.questions) {
    const value = valueOf(item, draft.given[item.id] ?? nothing());
    if (value !== undefined) out[item.id] = value;
  }

  return out;
}

export function words(item: WerkQuestionItem, given: Given): string {
  const value = valueOf(item, given);

  return value === undefined ? 'Skipped' : [value].flat().join(', ');
}

export type Action =
  | {do: 'option'; index: number}
  | {do: 'move'; by: 1 | -1}
  | {do: 'choose'}
  | {do: 'next'}
  | {do: 'back'}
  | {do: 'leave-field'}
  | {do: 'away'}
  | {do: 'swallow'};

export interface Press {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
  isComposing: boolean;
}

/** Where the keyboard is inside the panel. */
export type At = 'panel' | 'row' | 'field' | 'area' | 'button';

/** What a key pressed inside the panel does; undefined leaves it to the page. */
export function actionFor(e: Press, at: At): Action | undefined {
  if (e.isComposing) return undefined;
  // A key held down never walks through the questions.
  if (e.key === 'Enter' && e.repeat) return {do: 'swallow'};
  const command = (e.metaKey || e.ctrlKey) && !e.altKey;
  if (e.key === 'Enter' && command) return {do: 'next'};
  if (e.metaKey || e.ctrlKey || e.altKey) return undefined;
  const field = at === 'field' || at === 'area';
  if (e.key === 'Escape') return {do: field ? 'leave-field' : 'away'};
  if (e.shiftKey) return undefined;

  if (field) {
    // Enter is a new line in a long answer.
    return e.key === 'Enter' && at === 'field' ? {do: 'next'} : undefined;
  }

  if (/^[1-9]$/.test(e.key)) return {do: 'option', index: Number(e.key) - 1};
  if (e.key === 'ArrowDown') return {do: 'move', by: 1};
  if (e.key === 'ArrowUp') return {do: 'move', by: -1};
  if (e.key === 'ArrowLeft') return {do: 'back'};
  if (e.key === 'ArrowRight') return {do: 'next'};
  if (e.key === 'Enter' && at === 'row') return {do: 'choose'};

  return undefined;
}

/** The drafts to keep: recent ones, not too many or too big, the newest first to stay. */
export function prune(
  drafts: Record<string, Draft>,
  now: number,
): Record<string, Draft> {
  const out: Record<string, Draft> = {};
  let size = 0;
  let count = 0;

  for (const [id, draft] of Object.entries(drafts).sort(
    ([, a], [, b]) => b.at - a.at,
  )) {
    if (now - draft.at > MAX_AGE_MS || count >= MAX_DRAFTS) continue;
    size += JSON.stringify(draft).length;
    if (size > MAX_DRAFT_CHARS && count) continue;
    out[id] = draft;
    count++;
  }

  return out;
}
