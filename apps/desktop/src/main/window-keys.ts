import type {TabKeyAction} from '@n8n-loop/protocol/host-api/ipc';

import {
  type ShortcutId,
  fromElectronInput,
  matchesShortcut,
} from '../shared/shortcuts';
import type {KeyInput} from './find-keys';

export type WindowKeyPush = 'closeKey' | 'newKey' | 'newTabKey' | 'settingsKey';
type NavDirection = 'back' | 'forward';

/** Mouse event fields `before-mouse-event` delivers (`button` includes `'back'` and `'forward'` at runtime). */
interface MouseInput {
  type: string;
  button?: string;
}

/** The shortcuts main takes from any frame of the window, and the push each sends the page. */
const WINDOW_KEYS: [ShortcutId, WindowKeyPush][] = [
  ['close-tab', 'closeKey'],
  ['new-thread', 'newKey'],
  ['new-tab', 'newTabKey'],
  ['settings', 'settingsKey'],
];

/** Cmd+W, Cmd+N, Cmd+T and Cmd+, on macOS (Ctrl elsewhere), with no other modifier; null for any other key. */
export function windowKeyPush(
  input: KeyInput,
  platform: string,
): WindowKeyPush | null {
  if (input.type !== 'keyDown') return null;
  const press = fromElectronInput(input);
  const env = {mac: platform === 'darwin', local: true};

  return (
    WINDOW_KEYS.find(([id]) => matchesShortcut(id, press, env))?.[1] ?? null
  );
}

/**
 * Tab and workspace switching shortcuts (Slack / Discord style) taken from any frame of the window:
 * - Ctrl+Tab / Ctrl+Shift+Tab: next / previous tab
 * - Cmd+Shift+[ / Cmd+Shift+] on macOS (Ctrl+Shift+[ / ] elsewhere): previous / next tab
 * - Cmd+1…9 (Ctrl+1…9 elsewhere): jump to workspace 1…9 in the rail
 */
export function windowTabKey(
  input: KeyInput,
  platform: string,
): TabKeyAction | null {
  if (input.type !== 'keyDown') return null;
  const press = fromElectronInput(input);
  const env = {mac: platform === 'darwin', local: true};
  if (matchesShortcut('next-tab', press, env)) return {kind: 'cycle', step: 1};
  if (matchesShortcut('prev-tab', press, env)) return {kind: 'cycle', step: -1};
  if (!matchesShortcut('pick-project', press, env)) return null;
  const digit =
    /^Digit([1-9])$/.exec(input.code ?? '')?.[1] ??
    /^([1-9])$/.exec(input.key)?.[1];

  return digit ? {kind: 'workspace', index: Number(digit)} : null;
}

/** Mouse Back and Forward side buttons on press or release; null for every other button or mouse event. */
export function windowMouseNav(input: MouseInput): NavDirection | null {
  if (input.type !== 'mouseDown' && input.type !== 'mouseUp') return null;
  if (input.button === 'back') return 'back';
  if (input.button === 'forward') return 'forward';

  return null;
}
