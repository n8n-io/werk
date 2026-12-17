/** Reading what MCP tools return to host-side services (Tasks sync, link previews), which call them without a model. */

/** A tool's structured content, or JSON in its text, bare or in a fence; null when neither parses. */
export function parseJsonLoose(text: string, structured?: unknown): unknown {
  if (structured !== undefined) return structured;
  const trimmed = text.trim();
  if (!trimmed) return null;

  try {
    return JSON.parse(trimmed);
  } catch {
    // Try extracting a JSON object/array block if wrapped in prose or fences.
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);

    if (fenced?.[1]) {
      try {
        return JSON.parse(fenced[1]);
      } catch {
        // ignore
      }
    }

    return null;
  }
}

export function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : null;
}

export function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}
