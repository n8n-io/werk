import {local} from './host';
import {applyTerminalDefaults} from './terminal-settings';

let loading: Promise<void> | undefined;

/** Read once per window. Web clients use the built-in terminal theme. */
export async function loadTerminalDefaults(): Promise<void> {
  const api = local();
  if (!api?.terminalAppearance) return;

  return (loading ??= api
    .terminalAppearance()
    .then(applyTerminalDefaults)
    .catch(() => undefined));
}
