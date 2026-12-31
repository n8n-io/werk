/**
 * What voice asks before it runs something a mod offers. A mod says no more about an action than its name, so the name
 * decides, and what the input says to do when one action covers several.
 */

/** What is gone after this may not come back, so a misheard word must never do it. */
const FOR_GOOD =
  /\b(delete|remove|erase|reset|clear|purge|wipe|discard|destroy|drop|uninstall|revoke|disconnect)(d|ed)?\b/;

/** Other people see it, or it is hard to take back. */
const REACHES_OUT =
  /\b(merge|publish|deploy|release|send|post|reply|comment|submit|approve|reject|close|cancel|invite|share|transfer|pay|buy|order|push|force|revert|rollback|overwrite|replace|restart|kill|install)(d|ed|led)?\b/;

/** What a name starts with when the rest is only what it looks at, as in "list comments" or "get release". */
const READS = /^(get|list|show|read|find|search|fetch|view|load|count)\b/;

/** Input fields that say what to do, in actions such as `manage_pr({action: 'merge'})`. */
const VERB_FIELDS = new Set([
  'action',
  'operation',
  'op',
  'method',
  'command',
  'verb',
  'event',
  'state',
  'status',
]);

/** The words of a name in code: "riskChecked" and "save_pin" become "risk checked" and "save pin". */
export function modActionWords(name: string): string {
  return name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase();
}

/** An action with what it is given, for the question before it: a yes should say yes to something. */
export function modActionSaid(
  mod: string,
  action: string,
  input?: unknown,
): string {
  const given =
    input && typeof input === 'object'
      ? Object.entries(input)
          .filter(([, value]) => value !== undefined && value !== null)
          .map(([key, value]) => {
            const text =
              typeof value === 'string' ? value : JSON.stringify(value);

            return `${modActionWords(key)} ${text.replace(/\s+/g, ' ').slice(0, 80)}`;
          })
          .join(', ')
      : '';

  return `${mod}: ${modActionWords(action)}${given ? ` (${given})` : ''}`.slice(
    0,
    300,
  );
}

/** `user`: only they do it, by hand. `ask`: it waits for a yes. Null: they asked for it, so it just runs. */
export function modActionNeeds(
  name: string,
  input?: unknown,
): 'user' | 'ask' | null {
  const verbs =
    input && typeof input === 'object' && !Array.isArray(input)
      ? Object.entries(input).flatMap(([key, value]) =>
          VERB_FIELDS.has(key.toLowerCase()) && typeof value === 'string'
            ? value.slice(0, 80)
            : [],
        )
      : [];

  const called = modActionWords(name);
  const asked = verbs.map(modActionWords).join(' ');
  if (FOR_GOOD.test(`${called} ${asked}`)) return 'user';

  return REACHES_OUT.test(READS.test(called) ? asked : `${called} ${asked}`)
    ? 'ask'
    : null;
}
