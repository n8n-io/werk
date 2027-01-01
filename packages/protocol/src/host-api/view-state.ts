/** Changes to single entries of a view-state value that is a map: each entry's new value, or null to forget it. */
export type ViewStateEntries = Record<string, unknown>;

/**
 * `held` with `changes` made to it and every other entry left as it is; undefined once nothing is left. What changed
 * goes last, so the entries stay in the order they were changed in. The host and its clients both use it, so what a
 * window shows before the host answers is what the host will keep.
 */
export function withViewStateEntries(
  held: unknown,
  changes: ViewStateEntries,
): Record<string, unknown> | undefined {
  const isMap =
    typeof held === 'object' && held !== null && !Array.isArray(held);

  const entries = new Map<string, unknown>(isMap ? Object.entries(held) : []);

  for (const [id, value] of Object.entries(changes)) {
    entries.delete(id);
    if (value !== null) entries.set(id, value);
  }

  return entries.size ? Object.fromEntries(entries) : undefined;
}
