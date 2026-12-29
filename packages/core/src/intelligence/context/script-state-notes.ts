import type {ModelMessage, ToolResultPart} from 'ai';

import {OUTPUT, PART, ROLE} from '../../shared/constants.ts';
import type {NoteSource} from './notes.ts';

/** The last script that ran and may have kept something in `state`, by its call id. */
export function lastStateScript(
  messages: readonly ModelMessage[],
  pending: readonly ToolResultPart[] = [],
): string | undefined {
  const ran = new Map(pending.map(p => [p.toolCallId, p.output]));

  for (const m of messages.toReversed()) {
    if (typeof m.content === 'string') continue;

    if (m.role === ROLE.tool) {
      for (const p of m.content)
        if (p.type === PART.toolResult) ran.set(p.toolCallId, p.output);
    } else if (m.role === ROLE.assistant) {
      const script = m.content.findLast(
        p =>
          p.type === PART.toolCall &&
          ran.has(p.toolCallId) &&
          usesState(p.input, ran.get(p.toolCallId)),
      );

      if (script?.type === PART.toolCall) return script.toolCallId;
    }
  }

  return undefined;
}

export function usesState(
  input: unknown,
  output?: ToolResultPart['output'],
): boolean {
  if (!input || typeof input !== 'object') return false;
  // Python persists variables implicitly, Luau and JavaScript use explicit state.
  if ('python' in input && typeof input.python === 'string') return true;
  const {code: js, luau} = input as {code?: unknown; luau?: unknown};
  const code = luau ?? js;
  if (typeof code !== 'string') return false;

  if (/\bstate\b/.test(code)) return true;
  if (!output) return false;
  const text =
    output.type === OUTPUT.text ? output.value : JSON.stringify(output);

  // A large result is kept as `state._last` without the script asking for it.
  return text.includes('state._last');
}

/**
 * Tells the agent, once, that what its scripts kept in `state` is gone: that is in memory only, and the conversation
 * goes on in a new session. `lost` is the last script of an earlier session that may have used it.
 */
export function scriptStateNotes(lost: () => string | undefined): NoteSource {
  return {
    id: 'script-state',
    at: ['turn', 'step'],
    withContext: true,
    check({last}) {
      const key = lost();
      if (!key || key === last) return undefined;

      return {
        key,
        text: "`state` in run_script was emptied when the session restarted. Earlier Python variables, JavaScript state and Luau state are no longer available. Load what you still need again. A value missing from `state` doesn't mean the work wasn't done: check before you repeat anything that can't be undone, such as sending a message.",
      };
    },
  };
}
