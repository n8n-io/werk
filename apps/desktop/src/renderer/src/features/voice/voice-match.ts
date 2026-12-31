/** The words of a text, in any script. Accents don't count: people and transcripts leave them out. */
export function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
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

/** Whether the microphone picked up the app's own reply. Short answers like "yes" can repeat a word of it, so they never count. */
export function isEcho(heard: string, spoken: string): boolean {
  const words = norm(heard).split(' ').filter(Boolean);
  if (words.length < 3) return false;
  const said = new Set(norm(spoken).split(' '));

  return words.filter(w => said.has(w)).length / words.length >= 0.8;
}
