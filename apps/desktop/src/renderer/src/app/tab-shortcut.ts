import type {TabKeyAction} from '@n8n-loop/protocol/host-api/ipc';

import {
  type KeyPress,
  type ShortcutEnv,
  matchesShortcut,
} from '../../../shared/shortcuts';

/**
 * Tab and workspace switching shortcuts (Slack / Discord style), on the web; main takes them on desktop
 * (window-keys.ts):
 * - Ctrl+Tab / Ctrl+Shift+Tab: next / previous tab
 * - Cmd+Shift+[ / Cmd+Shift+] on macOS (Ctrl+Shift+[ / ] elsewhere): previous / next tab
 * - Cmd+1…9 (Ctrl+1…9 elsewhere): jump to workspace 1…9 in the rail
 */
export function tabShortcut(e: KeyPress, mac: boolean): TabKeyAction | null {
  return tabAction(e, {mac, local: false});
}

function tabAction(e: KeyPress, env: ShortcutEnv): TabKeyAction | null {
  if (matchesShortcut('next-tab', e, env)) return {kind: 'cycle', step: 1};
  if (matchesShortcut('prev-tab', e, env)) return {kind: 'cycle', step: -1};
  if (!matchesShortcut('pick-project', e, env)) return null;
  const digit =
    /^Digit([1-9])$/.exec(e.code ?? '')?.[1] ?? /^([1-9])$/.exec(e.key)?.[1];

  return digit ? {kind: 'workspace', index: Number(digit)} : null;
}
