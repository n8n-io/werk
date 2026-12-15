/** Sort object keys so the order of the arguments does not affect a comparison. */
export function canonicalStringify(
  value: unknown,
  seen = new WeakSet<object>(),
): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'undefined';
  }

  if (seen.has(value)) return '"[circular]"';
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      return `[${value.map(v => canonicalStringify(v, seen)).join(',')}]`;
    }

    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));

    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v, seen)}`).join(',')}}`;
  } finally {
    seen.delete(value);
  }
}
