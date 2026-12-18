import {type KeyPress, matchesShortcut} from '../../../shared/shortcuts';

/**
 * Whether a key press is Cmd+, (Ctrl+, elsewhere), the Settings shortcut. Matches the character typed, not the
 * physical key, so it follows the keyboard layout as the desktop app's does.
 */
export function isSettingsShortcut(e: KeyPress, mac: boolean): boolean {
  return matchesShortcut('settings', e, {mac});
}
