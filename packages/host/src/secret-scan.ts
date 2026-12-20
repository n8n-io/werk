/** Patterns for credentials with a recognisable shape. Kept specific, so ordinary notes about code don't trip them. */
const PATTERNS: [kind: string, pattern: RegExp][] = [
  [
    'private key',
    /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|(?:[ \t]*\r?\n(?:[A-Za-z0-9+/=]{16,}|(?:Proc-Type|DEK-Info):[^\r\n]*)[ \t]*)+)?/,
  ],
  ['Anthropic key', /\bsk-ant-[\w-]{20,}/],
  ['OpenAI key', /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{40,})/],
  ['AWS key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['Google key', /\bAIza[\w-]{35}\b/],
  ['Slack token', /\bxox[abprs]-[\w-]{10,}/],
  ['Stripe key', /\b[rs]k_(?:live|test)_[A-Za-z0-9]{20,}/],
  ['JWT', /\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/],
  ['credentials in a URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]{3,}@/i],
  [
    'assigned secret',
    /\b(?:[A-Za-z0-9_-]*[_-])?(?:api[_-]?key|secret|token|password|passwd)(?:[_-][A-Za-z0-9_-]*)?\b["']?\s*[:=]\s*["']?[^\s"',}]{12,}/i,
  ],
];

/** PATTERNS made global once, for `redactSecrets`, which runs on every string of an export. `replace` starts each from 0. */
const GLOBAL_PATTERNS = PATTERNS.map(
  ([kind, p]) => [kind, new RegExp(p.source, `${p.flags}g`)] as const,
);

/**
 * The kinds of secret `text` seems to contain, or an empty list. `known` are values the host already keeps secret
 * (saved API keys and tokens), found wherever they appear.
 */
export function findSecrets(
  text: string,
  known: Iterable<string> = [],
): string[] {
  const kinds = PATTERNS.filter(([, p]) => p.test(text)).map(([k]) => k);

  for (const value of known)
    if (value.length >= 8 && text.includes(value)) {
      kinds.push('a saved credential');
      break;
    }

  return kinds;
}

/**
 * `text` with every secret `findSecrets` would find replaced by `placeholder`, and how many were. An assigned secret
 * keeps its name, so `API_KEY=…` still reads as which setting it was.
 */
export function redactSecrets(
  text: string,
  known: readonly string[],
  placeholder: string,
): {text: string; count: number} {
  let count = 0;
  let out = text;

  for (const value of known) {
    if (value.length < 8 || !out.includes(value)) continue;
    const parts = out.split(value);
    count += parts.length - 1;
    out = parts.join(placeholder);
  }

  for (const [kind, global] of GLOBAL_PATTERNS) {
    out = out.replace(global, match => {
      if (match.includes(placeholder)) return match;
      count++;
      if (kind !== 'assigned secret') return placeholder;
      const name = /^[^:=]*[:=]\s*["']?/.exec(match)?.[0] ?? '';

      return `${name}${placeholder}`;
    });
  }

  return {text: out, count};
}
