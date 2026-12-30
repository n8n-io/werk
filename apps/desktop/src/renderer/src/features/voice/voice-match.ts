export function norm(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function scoreMatch(candidate: string, query: string): number {
  const c = norm(candidate);
  const q = norm(query);
  if (!q || !c) return 0;
  if (c === q) return 100;
  if (c.startsWith(q)) return 85;
  if (c.includes(q)) return 70;
  const qTokens = q.split(' ').filter(Boolean);
  if (qTokens.length === 0) return 0;
  let hits = 0;

  for (const tok of qTokens) {
    if (c.includes(tok)) hits++;
  }

  if (hits === 0) return 0;

  return Math.round((hits / qTokens.length) * 60);
}
