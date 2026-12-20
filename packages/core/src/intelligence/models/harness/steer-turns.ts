import {isSteered} from '@n8n-werk/protocol';
import type {ModelMessage} from 'ai';

import {ROLE} from '../../../shared/constants.ts';

/**
 * Brief assistant separator placed between a `tool` result and a steered `user` message on Anthropic.
 *
 * `@ai-sdk/anthropic` merges adjacent `tool` and `user` messages into one Anthropic `role: "user"` turn
 * (`[tool_result, text]`). When Claude receives a user steer inside the same turn as a tool result, it
 * frequently treats the steer as passive mid-loop context and immediately emits more tool calls without
 * writing a visible reply. Placing a short assistant separator between them gives the steered message its
 * own `role: "user"` turn while staying deterministic across steps so the prompt cache prefix stays intact.
 */
export const STEER_TURN_SEPARATOR = '[Paused to read user message]';

/**
 * Splits adjacent `tool` → steered `user` messages with an ephemeral assistant turn so Anthropic does not
 * merge them into a single `user` block. Leaves the input array untouched when no such boundary exists.
 */
export function splitSteeredTurns(messages: ModelMessage[]): ModelMessage[] {
  let needsSplit = false;

  for (let i = 1; i < messages.length; i++) {
    if (messages[i - 1]?.role === ROLE.tool && isSteered(messages[i]!)) {
      needsSplit = true;
      break;
    }
  }

  if (!needsSplit) return messages;

  const out: ModelMessage[] = [];

  for (let i = 0; i < messages.length; i++) {
    const message = messages[i]!;

    if (i > 0 && messages[i - 1]?.role === ROLE.tool && isSteered(message)) {
      out.push({role: ROLE.assistant, content: STEER_TURN_SEPARATOR});
    }

    out.push(message);
  }

  return out;
}
