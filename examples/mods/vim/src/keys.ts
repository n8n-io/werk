// How a press is named and what a run of keys means where the keyboard is. No DOM here, so Node tests it.

import type {Action, Groups, Keymap, When} from './keymap.ts';

type KeyLike = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>;

const NAMES: Readonly<Record<string, string>> = {' ': 'SPC', Escape: 'Esc'};
const NOT_KEYS: ReadonlySet<string> = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'Dead',
  'Process',
  'Unidentified',
]);

/** A press as `keymap.ts` writes it; `null` for what is never read: a modifier alone, Cmd, Ctrl with Alt (AltGr). */
export function tokenOf(event: KeyLike): string | null {
  if (event.metaKey || (event.ctrlKey && event.altKey)) return null;

  if (event.altKey) {
    const typed = underOption(event);
    if (typed !== undefined) return `A-${typed}`;
  }

  if (NOT_KEYS.has(event.key)) return null;
  const name = NAMES[event.key] ?? event.key;
  if (event.ctrlKey)
    return `C-${name.length === 1 ? name.toLowerCase() : name}`;

  return event.altKey ? `A-${name}` : name;
}

/** The key under a Mac's Option, which types a character of its own (Option+X is `≈`, Option+N a dead key). */
function underOption(event: KeyLike): string | undefined {
  if (event.key !== 'Dead' && !/^[^\x20-\x7e]$/u.test(event.key))
    return undefined;
  const letter = /^Key([A-Z])$/.exec(event.code)?.[1];
  if (letter !== undefined)
    return event.shiftKey ? letter : letter.toLowerCase();

  return /^Digit(\d)$/.exec(event.code)?.[1];
}

/** Whether a held key runs `action` again: moving does, anything done once does not (a pane closed, then the next). */
export const repeats = (action: Action): boolean =>
  /^(cursor\.(left|right|up|down|word|block|message)|scroll\.|(list|rail)\.(down|up)$|search\.(next|previous)$|control\.(next|previous|left|right)$)/.test(
    action,
  );

export type Match =
  | {readonly kind: 'run'; readonly action: Action; readonly label: string}
  | {readonly kind: 'pending'}
  | {readonly kind: 'none'};

/**
 * What `typed` (every key of the run so far) means in `contexts`, the most specific first. The first of `keymaps` that
 * knows it decides (a person's own before the mod's), in each a whole binding before a longer one it begins. But a
 * longer one of a more specific context comes first: `a p` while selecting, though `a` alone writes in normal mode.
 */
export function matchKeys(
  keymaps: readonly Keymap[],
  contexts: readonly When[],
  typed: string,
): Match {
  for (const keymap of keymaps) {
    let longer = false;

    for (const when of contexts) {
      for (const [keys, action, label] of keymap[when]) {
        if (keys === typed) return {kind: 'run', action, label};
        longer ||= keys.startsWith(`${typed} `);
      }

      if (longer) return {kind: 'pending'};
    }
  }

  return {kind: 'none'};
}

/** What a key does next: `action` runs, or (`more`) begins the group `label`. */
export interface Hint {
  readonly key: string;
  readonly label: string;
  readonly action: Action | undefined;
}

/** What may follow `typed` (`""`: every first key), one row a key, a shadowed binding left out. */
export function hintsAfter(
  keymaps: readonly Keymap[],
  groups: Groups,
  contexts: readonly When[],
  typed: string,
): readonly Hint[] {
  const prefix = typed === '' ? '' : `${typed} `;
  const hints = new Map<string, Hint>();

  for (const keymap of keymaps)
    for (const when of contexts)
      for (const [keys, action, label] of keymap[when]) {
        if (!keys.startsWith(prefix)) continue;
        const [key, ...rest] = keys.slice(prefix.length).split(' ');
        if (key === undefined || hints.has(key)) continue;
        hints.set(
          key,
          rest.length > 0
            ? {key, label: groups[prefix + key] ?? '…', action: undefined}
            : {key, label, action},
        );
      }

  return [...hints.values()];
}

const MOST = 200;

/** The count `count` with digit `token` typed after it; `undefined` when it is no digit of a count (`0` starts none). */
export function countWith(
  count: number | undefined,
  token: string,
): number | undefined {
  if (!/^\d$/.test(token) || (token === '0' && count === undefined))
    return undefined;

  return Math.min(MOST, (count ?? 0) * 10 + Number(token));
}

/** `count` labels of the home row's letters, none the start of another, as short as they can be. */
export function hintLabels(count: number): readonly string[] {
  const letters = 'asdfghjklewrio';
  let labels = [''];
  while (labels.length < count)
    labels = labels.flatMap(label =>
      [...letters].map(letter => label + letter),
    );

  return labels.slice(0, count);
}
