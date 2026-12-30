import {MAX_GOAL} from '@n8n-werk/protocol';

export type GoalCommand =
  | {kind: 'show'}
  | {kind: 'clear'}
  | {kind: 'set'; condition: string};

/**
 * Matches `/goal <condition>`, `/goal clear` and `/goal` alone at the start of a composer message (case-insensitive).
 * Returns `null` when the text is a normal message.
 */
export function parseGoal(text: string): GoalCommand | null {
  const m = /^\/goal(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const condition = (m[1] ?? '').trim();
  if (!condition) return {kind: 'show'};
  if (condition.toLowerCase() === 'clear') return {kind: 'clear'};

  return {kind: 'set', condition};
}

/**
 * Why a `/goal` can't go out as it is, or null when it can. A goal set while the agent works isn't a message, so what's
 * attached would never reach the agent.
 */
export function goalProblem(
  command: GoalCommand,
  opts: {running: boolean; attached: boolean},
): string | null {
  if (command.kind !== 'set') return null;
  if (command.condition.length > MAX_GOAL)
    return `A goal can have at most ${MAX_GOAL} characters.`;
  if (opts.running && opts.attached)
    return "A goal set while the agent works can't take files or comments along. Send those as a message first.";

  return null;
}
