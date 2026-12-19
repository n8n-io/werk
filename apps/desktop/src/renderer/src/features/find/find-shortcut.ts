import {type KeyPress, matchesShortcut} from '../../../../shared/shortcuts';

/** Where a focused element keeps its keys: a terminal's are the shell's. Code editors use the app's find. */
const OWN_KEYS = '.xterm';

const FIND_SHORTCUTS = [
  ['find', 'open'],
  ['find-next', 'next'],
  ['find-prev', 'previous'],
] as const;

/** What a key press in the app window asks of find, or null when it's not find's to take. */
export function findShortcut(
  e: KeyPress & Pick<KeyboardEvent, 'target'>,
  mac: boolean,
): 'open' | 'next' | 'previous' | null {
  const env = {mac, local: true};
  const action = FIND_SHORTCUTS.find(([id]) =>
    matchesShortcut(id, e, env),
  )?.[1];

  if (!action) return null;
  const target = e.target as {closest?: (s: string) => unknown} | null;
  if (typeof target?.closest === 'function' && target.closest(OWN_KEYS))
    return null;

  return action;
}
