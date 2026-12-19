/**
 * The shortcut table (shared/shortcuts.ts) as a component uses it: these know where the page runs (macOS or not, the
 * desktop app or the web), so a component only names the shortcut. Main and pure functions, which tests run for every
 * platform, use `matchesShortcut` and `shortcutLabel` and say the platform themselves.
 */

import {
  type KeyPress,
  type SendKey,
  type ShortcutId,
  matchesShortcut,
} from '../../../shared/shortcuts';
import {local} from './host';
import {IS_MAC} from './platform';
import {shortcutLabel} from './shortcut-labels';

export type {ShortcutId} from '../../../shared/shortcuts';

/** Whether a key press is the shortcut `id` here; `sendKey` for the shortcuts that follow the send-key setting. */
export function isShortcut(
  id: ShortcutId,
  e: KeyPress,
  options: {sendKey?: SendKey} = {},
): boolean {
  return matchesShortcut(id, e, {
    mac: IS_MAC,
    local: Boolean(local()),
    ...options,
  });
}

/** The shortcut as a tooltip or menu shows it here, e.g. `'⇧⌘F'` or `'Ctrl+Shift+F'`; `keyLabel` picks one key of a range. */
export function shortcutHint(
  id: ShortcutId,
  keyLabel?: string,
  options?: {spaced?: boolean},
): string | undefined {
  return shortcutLabel(
    id,
    {mac: IS_MAC, local: Boolean(local())},
    keyLabel,
    options,
  );
}
