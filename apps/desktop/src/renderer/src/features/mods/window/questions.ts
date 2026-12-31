/** The agent's questions as mods see them (`WerkQuestion`), and a mod's answer as the host takes it. */
import type {PendingAction, Question, QuestionAnswer} from '@n8n-werk/protocol';
import type {
  WerkQuestion,
  WerkQuestionItem,
} from '@n8n-werk/protocol/host-api/window-mods';

/** What a question card asks; the id is the approval request's. */
export interface AskedQuestions {
  id: string;
  questions: Question[];
}

/** As much of a transcript item as this reads. */
interface TranscriptItem {
  kind: string;
  id: string;
  status?: string;
  action?: PendingAction;
}

/** The questions of an item the agent waits for an answer to. Only its questions, never something to allow. */
const questionsOf = (item: TranscriptItem): Question[] | null =>
  item.kind === 'approval' &&
  item.status === 'pending' &&
  item.action?.kind === 'question'
    ? item.action.questions
    : null;

export const isAsked = (item: TranscriptItem): boolean =>
  questionsOf(item) !== null;

export const askedIn = (
  items: readonly TranscriptItem[],
): readonly AskedQuestions[] =>
  items.flatMap(item => {
    const questions = questionsOf(item);

    return questions ? [{id: item.id, questions}] : [];
  });

/** Whether the agent waits for the user to allow what this item would do: a command, a tool, a change to the app. */
export const isApprovalAsked = (item: TranscriptItem): boolean =>
  item.kind === 'approval' &&
  item.status === 'pending' &&
  item.action?.kind !== 'question';

export const isAny = (items: readonly unknown[]): boolean => items.length > 0;

export const NOTHING_ASKED: readonly AskedQuestions[] = [];

function toItem(q: Question, index: number): WerkQuestionItem {
  const labels = q.labels ?? ['Yes', 'No'];
  const options =
    q.type === 'choice'
      ? (q.options ?? []).map(o => ({
          label: o.label,
          ...(o.description ? {description: o.description} : {}),
          ...(o.label === q.recommended ? {recommended: true} : {}),
        }))
      : q.type === 'confirm'
        ? labels.map(label => ({label}))
        : [];

  return {
    id: String(index),
    type: q.type,
    prompt: q.prompt,
    ...(q.details ? {details: q.details} : {}),
    options,
    multiple: q.type === 'choice' && Boolean(q.multiple),
    // Every kind of question takes the user's own words.
    allowsText: true,
    ...(q.multiline ? {multiline: true} : {}),
    ...(q.placeholder ? {placeholder: q.placeholder} : {}),
    ...(q.default ? {default: q.default} : {}),
  };
}

export const toWerkQuestion = (
  asked: AskedQuestions,
  thread: string,
): WerkQuestion => ({
  id: asked.id,
  thread,
  title: asked.questions[0]?.prompt ?? '',
  questions: asked.questions.map(toItem),
});

function toAnswer(
  q: Question,
  given: string | string[],
): QuestionAnswer | null | undefined {
  const values = (Array.isArray(given) ? given : [given]).map(String);
  const labels = toItem(q, 0).options.map(o => o.label);
  const picked = labels.filter(l => values.includes(l));
  const own = values.filter(v => !labels.includes(v) && v.trim() !== '');
  if (!picked.length && !own.length) return null;

  if (q.type === 'text') return own.length === 1 ? {text: own[0]} : undefined;

  // One pick, or one answer of the user's own; several picks and one of those where any may be picked.
  if (own.length > 1) return undefined;
  if (!(q.type === 'choice' && q.multiple) && picked.length + own.length > 1)
    return undefined;
  if (q.type === 'confirm')
    return picked.length ? {yes: picked[0] === labels[0]} : {text: own[0]};

  return {
    ...(picked.length ? {choices: picked} : {}),
    ...(own.length ? {text: own[0]} : {}),
  };
}

/** The answers in the card's order, null for a question left out; null when they don't fit it or answer nothing. */
export function toAnswers(
  questions: readonly Question[],
  given: Readonly<Record<string, string | string[]>>,
): (QuestionAnswer | null)[] | null {
  if (Object.keys(given).some(id => !questions[Number(id)])) return null;

  const answers = questions.map((q, i) => {
    const value = given[String(i)];

    return value === undefined ? null : toAnswer(q, value);
  });

  if (answers.includes(undefined) || !answers.some(Boolean)) return null;

  return answers as (QuestionAnswer | null)[];
}
