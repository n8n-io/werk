import {
  ASK_USER,
  describeAnswer,
  MAX_ANSWER_CHARS,
  MAX_QUESTIONS,
  type PendingAction,
  Question,
  type QuestionAnswer,
} from '@n8n-werk/protocol';
import {z} from 'zod';

import type {ToolProvider} from '../providers.ts';
import {ok, toolFromDef} from './define-tool.ts';

type QuestionAction = Extract<PendingAction, {kind: 'question'}>;

const schema = z.object({
  questions: z
    .array(Question)
    .min(1)
    .max(MAX_QUESTIONS)
    .describe('Shown together on one card; ask everything you need at once.'),
});

const DESCRIPTION = `Ask the user one or more questions on a card and wait for their answers. Question types:
- choice: pick one option, or several with multiple; mark the option you'd pick as recommended (the card labels it, so don't repeat it in the prompt). The user can always type their own answer instead.
- confirm: yes or no, with optional custom button labels. The user can type their own answer here too.
- text: a typed answer, one line or multiline, with an optional placeholder or default.
Keep prompt to the question alone. When the user must read or do something first (steps, links, logins, values to copy), put it in details as markdown: a numbered list for steps, \`code\` for URLs, paths and values, so the card stays easy to scan.
The user may skip the card; then decide yourself and say what you assumed.`;

const SECTION = `${ASK_USER} shows the user a card with questions and returns their answers. Use it when you need a decision or a detail only the user has, rather than ending your turn with a question. Prefer choice questions with concrete options over open text. Don't use it for what you can find out yourself, to approve edits or commands (those are asked about automatically), or for secrets such as API keys.`;

/** The tool that lets the agent ask the user questions, for hosts with a user to answer them. */
export function askUserTools(): ToolProvider {
  const tool = toolFromDef({
    description: DESCRIPTION,
    schema,
    async approval(input) {
      return {
        // Questions are always shown, whatever the approval policy: nothing runs, the user just answers.
        decision: 'ask',
        action: {kind: 'question', questions: input.questions},
        revise(revised) {
          if (revised.kind !== 'question')
            throw new Error('An answer must be to the same questions.');

          return checkAnswers(input.questions, revised);
        },
      };
    },
    async run(input, ctx) {
      const action = ctx.approved;

      if (action?.kind !== 'question' || action.skipped || !action.answers) {
        return ok(
          'The user skipped these questions without answering. Decide yourself, and tell the user what you assumed.',
          'Skipped',
        );
      }

      return ok(
        formatAnswers(input.questions, action.answers),
        summarize(input.questions, action.answers),
      );
    },
  });

  return {
    tools: {[ASK_USER]: tool},
    sections: [{slot: 'ask', title: 'Asking the user', body: SECTION}],
  };
}

/** The answers the user sent, checked against the questions asked; the questions themselves can't be changed. */
function checkAnswers(
  questions: readonly Question[],
  revised: QuestionAction,
): QuestionAction {
  const base: QuestionAction = {kind: 'question', questions: [...questions]};
  if (revised.skipped) return {...base, skipped: true};
  const answers = revised.answers;
  if (!answers) return {...base, skipped: true};
  if (answers.length !== questions.length)
    throw new Error('There must be one answer per question.');

  return {
    ...base,
    answers: questions.map((q, i) => checkAnswer(q, answers[i] ?? null)),
  };
}

function checkAnswer(
  q: Question,
  a: QuestionAnswer | null,
): QuestionAnswer | null {
  if (!a) return null;
  const text = a.text?.slice(0, MAX_ANSWER_CHARS);

  switch (q.type) {
    case 'confirm':
      if (a.yes !== undefined && text?.trim())
        throw new Error('This question takes one answer.');
      if (a.yes !== undefined) return {yes: a.yes};

      return text?.trim() ? {text: text.trim()} : null;
    case 'text':
      return text?.trim() ? {text} : null;

    case 'choice': {
      const labels = new Set(q.options?.map(o => o.label));
      const choices = [...new Set(a.choices ?? [])];
      const unknown = choices.find(c => !labels.has(c));
      if (unknown !== undefined)
        throw new Error(`"${unknown}" isn't one of the options.`);
      const own = text?.trim() ? text.trim() : undefined;
      if (!q.multiple && choices.length + (own ? 1 : 0) > 1)
        throw new Error('This question takes one answer.');
      if (choices.length === 0 && !own) return null;

      return {
        ...(choices.length ? {choices} : {}),
        ...(own ? {text: own} : {}),
      };
    }
  }
}

function formatAnswers(
  questions: readonly Question[],
  answers: readonly (QuestionAnswer | null)[],
): string {
  return questions
    .map((q, i) => {
      const a = answers[i];
      let answer = describeAnswer(q, a);

      if (q.type !== 'text' && a?.text) {
        // Typed instead of (or as well as) picking an option, so the agent knows it isn't one of its own.
        const picked = a.choices?.length ? `${a.choices.join(', ')}; ` : '';
        answer = `${picked}their own answer: ${a.text}`;
      }

      return `${i + 1}. ${q.prompt}\n   Answer: ${answer ?? '(not answered)'}`;
    })
    .join('\n');
}

function summarize(
  questions: readonly Question[],
  answers: readonly (QuestionAnswer | null)[],
): string {
  if (questions.length === 1)
    return describeAnswer(questions[0]!, answers[0]) ?? 'Not answered';
  const n = questions.filter(
    (q, i) => describeAnswer(q, answers[i]) !== null,
  ).length;

  return `Answered ${n} of ${questions.length} questions`;
}
