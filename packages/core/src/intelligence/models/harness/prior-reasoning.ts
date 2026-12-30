import {isSteered} from '@n8n-werk/protocol';
import type {ModelMessage} from 'ai';

import {PART, ROLE} from '../../../shared/constants.ts';

/** Placeholder kept if stripping prior-turn reasoning leaves an assistant message empty. */
const ONLY_THOUGHT = '(no reply)';

/** Non-enumerable tag for ephemeral retry-hint user messages appended mid-turn by the session loop. */
const RETRY_HINT = Symbol.for('n8n-werk.retryHint');

/** Marks an ephemeral retry-hint user message so prior-turn reasoning stripping stays within the active turn. */
export function markRetryHint<T extends ModelMessage>(message: T): T {
  Object.defineProperty(message, RETRY_HINT, {value: true});

  return message;
}

/** Whether `message` is an ephemeral retry-hint user message appended during the active turn. */
export function isRetryHint(message: ModelMessage): boolean {
  return Boolean((message as unknown as Record<symbol, unknown>)[RETRY_HINT]);
}

type OptionsMap = Record<string, Record<string, unknown> | undefined>;

/** Whether a reasoning part carries provider-signed metadata (e.g. OpenRouter `reasoning_details`). */
function isSignedReasoningPart(options: OptionsMap | undefined): boolean {
  if (!options) return false;

  return Boolean(
    options.anthropic ||
    options.google?.thoughtSignature !== undefined ||
    options.vertex?.thoughtSignature !== undefined ||
    options.openrouter?.reasoning_details !== undefined,
  );
}

/**
 * Strips plain `reasoning` parts from assistant messages strictly before the active turn's user message while keeping
 * reasoning intact for tool-call steps, user steers, and retry hints within the active turn.
 *
 * OpenAI-compatible reasoning servers (DeepSeek, vLLM, SGLang, llama.cpp, Ollama, LM Studio) expect
 * `reasoning_content` to be preserved during same-turn tool-call loops (preserving KV cache and thought continuity)
 * and cleared once a new user turn begins. Signed provider reasoning blocks (such as OpenRouter `reasoning_details`)
 * are left untouched. Does not mutate `messages` and returns the same reference when nothing changes.
 */
export function stripPriorTurnReasoning(
  messages: ModelMessage[],
): ModelMessage[] {
  let activeTurnIdx = -1;

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];

    if (
      message?.role === ROLE.user &&
      !isSteered(message) &&
      !isRetryHint(message)
    ) {
      activeTurnIdx = i;
      break;
    }
  }

  if (activeTurnIdx <= 0) return messages;

  let out: ModelMessage[] | undefined;

  for (let i = 0; i < activeTurnIdx; i++) {
    const message = messages[i];
    if (
      !message ||
      message.role !== ROLE.assistant ||
      typeof message.content === 'string'
    )
      continue;

    const kept = message.content.filter(
      part =>
        !(
          part.type === PART.reasoning &&
          !isSignedReasoningPart(part.providerOptions as OptionsMap | undefined)
        ),
    );

    if (kept.length === message.content.length) continue;

    out ??= [...messages];
    out[i] = {
      ...message,
      content: kept.length > 0 ? kept : [{type: PART.text, text: ONLY_THOUGHT}],
    };
  }

  return out ?? messages;
}
