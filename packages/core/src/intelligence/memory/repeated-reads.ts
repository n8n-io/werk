import type {ModelMessage, ToolModelMessage} from 'ai';

import {OUTPUT, PART, ROLE} from '../../shared/constants.ts';
import {LIST_FILES, READ_FILE, SEARCH} from '../../shared/tool-names.ts';

const READS = new Set<string>([READ_FILE, LIST_FILES, SEARCH]);
const MIN_CHARS = 2_000;

/**
 * Keep each distinct read in full. If a later call has the same input and text,
 * point to the full result in this request. Never change an earlier message.
 */
export function collapseRepeatedReads(
  messages: readonly ModelMessage[],
): readonly ModelMessage[] {
  const calls = new Map<string, {name: string; key: string}>();
  const previous = new Map<string, {id: string; text: string}>();
  let view: ModelMessage[] | undefined;

  for (const [index, message] of messages.entries()) {
    if (message.role !== ROLE.tool) {
      calls.clear();

      if (message.role === ROLE.assistant && Array.isArray(message.content)) {
        for (const part of message.content) {
          if (part.type === PART.toolCall && READS.has(part.toolName)) {
            calls.set(part.toolCallId, {
              name: part.toolName,
              key: JSON.stringify([part.toolName, part.input]),
            });
          }
        }
      }

      continue;
    }

    let content: ToolModelMessage['content'] | undefined;

    for (const [i, part] of message.content.entries()) {
      if (part.type !== PART.toolResult) continue;
      const call = calls.get(part.toolCallId);
      if (call?.name !== part.toolName) continue;
      const {key} = call;
      const {output} = part;

      if (
        output.type !== OUTPUT.text ||
        output.value.length < MIN_CHARS ||
        output.value.startsWith('Error:') ||
        output.value.includes('<system_reminder>')
      ) {
        previous.delete(key);
        continue;
      }

      const earlier = previous.get(key);

      if (earlier?.text !== output.value) {
        previous.set(key, {id: part.toolCallId, text: output.value});
        continue;
      }

      const value = `[Identical to the full result of ${part.toolName} with the same arguments above (toolCallId="${earlier.id}").]`;
      if (value.length >= output.value.length) continue;
      content ??= [...message.content];
      content[i] = {...part, output: {...output, value}};
    }

    if (content) {
      view ??= [...messages];
      view[index] = {...message, content};
    }
  }

  return view ?? messages;
}
