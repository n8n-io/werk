import type {MemoryEntry} from '@n8n-werk/protocol';

/**
 * A memory entry on one line for a model's prompt, as "<id> | <topic> | <text> {key: value; ...}". `text` replaces the
 * entry's own, e.g. with the `|` taken out.
 */
export function memoryEntryLine(
  e: Pick<MemoryEntry, 'id' | 'topic' | 'text' | 'details'>,
  text = e.text,
): string {
  const details = e.details?.length
    ? ` {${e.details.map(d => `${d.key}: ${d.value}`).join('; ')}}`
    : '';

  return `${e.id} | ${e.topic} | ${text}${details}`;
}
