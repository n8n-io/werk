import {
  type KeyPress,
  type SendKey,
  type ShortcutId,
  matchesShortcut,
  shortcutLabel,
} from '../../../shared/shortcuts';
import {local} from './host';

export type {ShortcutId} from '../../../shared/shortcuts';

const MAC =
  typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');

/** Whether a key press is the shortcut `id` on this platform, in the desktop app or on the web as Loop runs. */
export function isShortcut(
  e: KeyPress,
  id: ShortcutId,
  options: {sendKey?: SendKey} = {},
): boolean {
  return matchesShortcut(id, e, {
    mac: MAC,
    local: Boolean(local()),
    ...options,
  });
}

/** The shortcut as a tooltip or menu shows it here, e.g. `'⇧⌘F'` or `'Ctrl+Shift+F'`; `keyLabel` picks one key of a range. */
export function shortcutHint(
  id: ShortcutId,
  keyLabel?: string,
): string | undefined {
  return shortcutLabel(id, {mac: MAC, local: Boolean(local())}, keyLabel);
}
