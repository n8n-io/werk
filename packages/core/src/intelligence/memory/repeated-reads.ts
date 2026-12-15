import type {ModelMessage, ToolModelMessage, ToolResultPart} from 'ai';

import {canonicalStringify} from '../../shared/canonical-stringify.ts';
import {OUTPUT, PART, ROLE} from '../../shared/constants.ts';

const MIN_CHARS = 2_000;

/** Older results have no read-only mark. Keep them in full. */
function readText(part: ToolResultPart): string | undefined {
  const {output} = part;

  if (
    part.providerOptions?.rokura?.readOnly === true &&
    output.type === OUTPUT.text &&
    output.value.length >= MIN_CHARS &&
    !output.value.startsWith('Error:') &&
    !output.value.includes('<system_reminder>')
  )
    return output.value;

  return undefined;
}

/**
 * Keep each distinct read in full. If a later call has the same input and text,
 * point to the full result in this request. Never change an earlier message.
 */
export function collapseRepeatedReads(
  messages: readonly ModelMessage[],
): readonly ModelMessage[] {
  const calls = new Map<string, {toolName: string; input: unknown}>();
  const previous = new Map<string, {id: string; text: string}>();
  let view: ModelMessage[] | undefined;

  for (const [index, message] of messages.entries()) {
    if (message.role !== ROLE.tool) {
      calls.clear();

      if (message.role === ROLE.assistant && Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === PART.toolCall) calls.set(part.toolCallId, part);
        }
      }

      continue;
    }

    let content: ToolModelMessage['content'] | undefined;

    for (const [i, part] of message.content.entries()) {
      if (part.type !== PART.toolResult) continue;
      const call = calls.get(part.toolCallId);
      if (call?.toolName !== part.toolName) continue;
      const text = readText(part);
      if (!text && !previous.size) continue;
      const key = canonicalStringify([call.toolName, call.input]);

      if (!text) {
        previous.delete(key);
        continue;
      }

      const earlier = previous.get(key);

      if (earlier?.text !== text) {
        previous.set(key, {id: part.toolCallId, text});
        continue;
      }

      const value = `[Identical to the full result of ${part.toolName} with the same arguments above (toolCallId="${earlier.id}").]`;
      if (value.length >= text.length) continue;
      content ??= [...message.content];
      content[i] = {...part, output: {type: OUTPUT.text, value}};
    }

    if (content) {
      view ??= [...messages];
      view[index] = {...message, content};
    }
  }

  return view ?? messages;
}
