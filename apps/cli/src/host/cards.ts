import {
  type ApprovalPolicy,
  describeProposal,
  describeRule,
  type PendingAction,
  type QuestionAnswer,
} from '@n8n-loop/protocol';

import type {CardAnswer, CardEvent} from './turn.ts';

/**
 * How `loop -p` answers a card, as nobody is there to: questions are skipped, and anything else runs only under
 * `yolo`. The host asks little under `yolo` (only changes to the app's setup), so this mostly turns those down.
 */
export function unattendedAnswer(
  policy: ApprovalPolicy,
  action: PendingAction,
): CardAnswer {
  if (action.kind === 'question')
    return {decision: 'approve', revised: {...action, skipped: true}};
  if (
    policy === 'yolo' &&
    !(action.kind === 'app' && action.proposal.domain === 'memory')
  )
    return {decision: 'approve'};

  return {
    decision: 'reject',
    note: `Nobody is here to approve this: the run is unattended, with the "${policy}" approval policy. Carry on without it.`,
  };
}

/** What a card asks, in a line or a few, for the terminal. */
function describeCard(action: PendingAction): string {
  switch (action.kind) {
    case 'exec':
      return `${action.summary ? `${action.summary}\n` : ''}Run \`${action.command}\`${action.outsideSandbox ? ' outside the sandbox' : ''}${action.reason ? ` (${action.reason})` : ''}`;
    case 'write':
      return `Write ${action.path}`;
    case 'mcp':
      return `${action.summary ?? `Use ${action.server}: ${action.tool}`}${action.reason ? ` (${action.reason})` : ''}`;
    case 'external':
      return `Use files in ${action.directory} (outside the workspace)`;
    case 'app':
      return describeProposal(action.proposal);
    case 'question':
      return action.questions.map(q => q.prompt).join('\n');
  }
}

export interface Ask {
  /** Asks one line; null when the card went away (answered elsewhere) or the user gave up. */
  (prompt: string): Promise<string | null>;
}

/** Asks the card's questions one by one: a number (or several, comma-separated) picks options, anything else is typed. */
async function answerQuestions(
  action: Extract<PendingAction, {kind: 'question'}>,
  ask: Ask,
  print: (text: string) => void,
): Promise<CardAnswer | null> {
  const answers: (QuestionAnswer | null)[] = [];

  for (const q of action.questions) {
    print(`\n? ${q.prompt}\n`);
    if (q.details) print(`  ${q.details.replace(/\n/g, '\n  ')}\n`);

    if (q.type === 'choice')
      q.options?.forEach((o, i) =>
        print(
          `  ${i + 1}. ${o.label}${o.label === q.recommended ? ' (recommended)' : ''}${o.description ? ` – ${o.description}` : ''}\n`,
        ),
      );

    const hint =
      q.type === 'confirm'
        ? `[y] ${q.labels?.[0] ?? 'Yes'} / [n] ${q.labels?.[1] ?? 'No'}`
        : q.type === 'choice'
          ? q.multiple
            ? 'numbers, comma-separated, or your own answer'
            : 'a number, or your own answer'
          : 'your answer';

    const line = await ask(
      `  (${hint}; empty to leave it, /skip to skip all) `,
    );

    if (line === null) return null;
    const text = line.trim();
    if (text === '/skip')
      return {decision: 'approve', revised: {...action, skipped: true}};

    if (!text) {
      answers.push(null);
      continue;
    }

    if (q.type === 'confirm') {
      answers.push({yes: /^y/i.test(text)});
      continue;
    }

    if (q.type === 'choice') {
      const picked = text
        .split(',')
        .map(part => q.options?.[Number(part.trim()) - 1]?.label);

      answers.push(
        picked.every(Boolean)
          ? {choices: picked as string[]}
          : {choices: [], text},
      );

      continue;
    }

    answers.push({text});
  }

  return {decision: 'approve', revised: {...action, answers}};
}

/** Asks the user about a card in the terminal. */
export async function askCard(
  card: CardEvent,
  ask: Ask,
  print: (text: string) => void,
): Promise<CardAnswer | null> {
  const {action} = card;
  if (action.kind === 'question') return answerQuestions(action, ask, print);

  print(`\n! ${describeCard(action)}\n`);
  if (action.kind === 'write' && action.preview)
    print(`  ${action.preview.slice(0, 1200).replace(/\n/g, '\n  ')}\n`);
  const always = card.suggest?.length
    ? ` / [a]lways (${card.suggest.map(describeRule).join('; ')})`
    : '';

  for (;;) {
    const line = await ask(`  Allow? [y]es / [n]o${always} `);
    if (line === null) return null;
    const choice = line.trim().toLowerCase();
    if (choice === 'y' || choice === 'yes') return {decision: 'approve'};
    if (always && (choice === 'a' || choice === 'always'))
      return {decision: 'approve', remember: card.suggest};

    if (choice === 'n' || choice === 'no') {
      const note = await ask('  Why not? (optional) ');

      return {decision: 'reject', ...(note?.trim() && {note: note.trim()})};
    }
  }
}
