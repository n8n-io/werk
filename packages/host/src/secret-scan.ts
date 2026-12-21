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
  [
    'credentials in a URL',
    /(?<![A-Za-z0-9])[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]*:[^\s/@]{3,}@/i,
  ],
  [
    'assigned secret',
    /(?<![A-Za-z0-9])(?:[A-Za-z0-9]{1,32}[_-]){0,4}(?:(?:api|access|auth|secret|private|signing)[_-]?key|(?:api|access|auth|client|refresh|session|secret|private|signing)[_-]?(?:secret|token|password|passwd)|secret[_-]access[_-]?key|secret|token|password|passwd|passphrase)\b["']?[ \t]*[:=](?:[ \t]*(?!"(?:\$[A-Za-z_][A-Za-z0-9_]{0,64}|\$\{[A-Za-z_][A-Za-z0-9_]{0,64}\}|process\.env\.[A-Za-z_][A-Za-z0-9_]{0,64})"|'(?:\$[A-Za-z_][A-Za-z0-9_]{0,64}|\$\{[A-Za-z_][A-Za-z0-9_]{0,64}\}|process\.env\.[A-Za-z_][A-Za-z0-9_]{0,64})'|(?:\$[A-Za-z_][A-Za-z0-9_]{0,64}|\$\{[A-Za-z_][A-Za-z0-9_]{0,64}\}|process\.env\.[A-Za-z_][A-Za-z0-9_]{0,64})(?=[;)}]*(?:$|\s)|,(?:$|\s)|[,;](?=[A-Za-z0-9_-]{1,64}[ \t]*[:=])))(?:"[^"\r\n]{12,}"|'[^'\r\n]{12,}'|(?:[^\s"',]|,(?![A-Za-z0-9_-]{1,64}[ \t]*[:=])){12,})|[ \t]*\r?\n(?:[ \t]*(?!"(?:\$[A-Za-z_][A-Za-z0-9_]{0,64}|\$\{[A-Za-z_][A-Za-z0-9_]{0,64}\}|process\.env\.[A-Za-z_][A-Za-z0-9_]{0,64})"|'(?:\$[A-Za-z_][A-Za-z0-9_]{0,64}|\$\{[A-Za-z_][A-Za-z0-9_]{0,64}\}|process\.env\.[A-Za-z_][A-Za-z0-9_]{0,64})')(?:"[^"\r\n]{12,}"|'[^'\r\n]{12,}')|[ \t]+(?!(?:\$[A-Za-z_][A-Za-z0-9_]{0,64}|\$\{[A-Za-z_][A-Za-z0-9_]{0,64}\}|process\.env\.[A-Za-z_][A-Za-z0-9_]{0,64})[ \t]*(?:\r?\n|$))[^\s"'=:,;]{12,}={0,2})(?=[ \t]*(?:\r?\n|$)))/i,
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
      if (match.includes(placeholder)) {
        const after = match.lastIndexOf(placeholder) + placeholder.length;
        const tail = match.slice(after);
        if (!tail) return match;
        const nested = redactSecrets(tail, [], placeholder);
        count += nested.count;

        return match.slice(0, after) + nested.text;
      }

      count++;
      if (kind !== 'assigned secret') return placeholder;
      const name =
        /^[^:=]*[:=](?:[ \t]*\r?\n)?[ \t]*["']?/.exec(match)?.[0] ?? '';

      const quote = name.endsWith('"') ? '"' : name.endsWith("'") ? "'" : '';

      return `${name}${placeholder}${quote}`;
    });
  }

  return {text: out, count};
}
