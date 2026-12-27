/** A workspace's name as it's saved and shown: trimmed, first letter upper-case ("demo" → "Demo"); the rest is kept as typed. */
export function workspaceName(name: string): string {
  const trimmed = name.trim();
  const first = trimmed.codePointAt(0);
  if (first === undefined) return trimmed;
  const head = String.fromCodePoint(first);

  return head.toLocaleUpperCase() + trimmed.slice(head.length);
}
