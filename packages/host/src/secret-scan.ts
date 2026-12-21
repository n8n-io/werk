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
    /(?<![A-Za-z0-9+.-])[a-z][a-z0-9+.-]{0,20}:\/\/[^\s/:@]*:[^\s/@]{3,}@/i,
  ],
];

/** PATTERNS made global once, for `redactSecrets`, which runs on every string of an export. `replace` starts each from 0. */
const GLOBAL_PATTERNS = PATTERNS.map(
  ([kind, p]) => [kind, new RegExp(p.source, `${p.flags}g`)] as const,
);

/**
 * Linear-time key=value / "key": value matcher. Key names are checked in `isSecretKeyName` so we avoid overlapping
 * quantifiers and only redact keys that actually name a credential.
 */
const ASSIGNED_VALUE =
  /(?<![A-Za-z0-9_-])([A-Za-z0-9_-]{1,64})(["']?[ \t]*[:=][ \t]*)(?:"([^"\r\n]{12,})"|'([^'\r\n]{12,})'|([^\s"',}]{12,}))/g;

const SECRET_LEAF_WORDS = new Set([
  'secret',
  'token',
  'password',
  'passwd',
  'passphrase',
  'apikey',
]);

const SECRET_KEY_PREFIXES = new Set([
  'api',
  'access',
  'secret',
  'private',
  'signing',
  'auth',
]);

function isSecretKeyName(key: string): boolean {
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[_-]+/)
    .filter(Boolean);

  if (words.length === 0) return false;
  const last = words[words.length - 1]!;
  if (SECRET_LEAF_WORDS.has(last)) return true;

  if (last === 'key' && words.length >= 2)
    return SECRET_KEY_PREFIXES.has(words[words.length - 2]!);

  return false;
}

function hasAssignedSecret(text: string): boolean {
  ASSIGNED_VALUE.lastIndex = 0;
  let m: RegExpExecArray | null;

  while ((m = ASSIGNED_VALUE.exec(text)) !== null)
    if (isSecretKeyName(m[1]!)) return true;

  return false;
}

/**
 * The kinds of secret `text` seems to contain, or an empty list. `known` are values the host already keeps secret
 * (saved API keys and tokens), found wherever they appear.
 */
export function findSecrets(
  text: string,
  known: Iterable<string> = [],
): string[] {
  const kinds = PATTERNS.filter(([, p]) => p.test(text)).map(([k]) => k);
  if (hasAssignedSecret(text)) kinds.push('assigned secret');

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

  for (const [, global] of GLOBAL_PATTERNS) {
    out = out.replace(global, match => {
      if (match.includes(placeholder)) return match;
      count++;

      return placeholder;
    });
  }

  out = out.replace(
    ASSIGNED_VALUE,
    (
      match,
      key: string,
      sep: string,
      dq: string | undefined,
      sq: string | undefined,
      bare: string | undefined,
    ) => {
      if (!isSecretKeyName(key) || match.includes(placeholder)) return match;
      count++;
      if (dq !== undefined) return `${key}${sep}"${placeholder}"`;
      if (sq !== undefined) return `${key}${sep}'${placeholder}'`;
      void bare;

      return `${key}${sep}${placeholder}`;
    },
  );

  return {text: out, count};
}
