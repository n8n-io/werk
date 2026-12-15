import {local} from './host';
import {applyTerminalDefaults} from './terminal-settings';

let loading: Promise<void> | undefined;

/** Read local terminal appearances once per window (pre-warmed at startup). Web clients use Loop's built-in theme. */
export async function loadTerminalDefaults(): Promise<void> {
  const api = local();
  if (!api?.terminalAppearance) return;

  return (loading ??= api
    .terminalAppearance()
    .then(applyTerminalDefaults)
    .catch(() => undefined));
}

/** Re-read local terminal configs from disk so edits in Ghostty/iTerm2/etc. take effect immediately. */
export async function refreshTerminalDefaults(): Promise<void> {
  const api = local();
  if (!api?.terminalAppearance) return;

  const task = api
    .terminalAppearance()
    .then(applyTerminalDefaults)
    .catch(() => undefined);

  loading = task;

  return task;
}
