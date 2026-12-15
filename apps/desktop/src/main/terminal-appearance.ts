import {homedir} from 'node:os';
import {join} from 'node:path';

import type {TerminalAppearance} from '@n8n-loop/protocol/host-api/types';

import {readGhosttyAppearance} from './ghostty-appearance';
import {macTerminalAppearance} from './mac-terminal-appearance';
import {
  readAlacritty,
  readKitty,
  readWezTerm,
  readWindowsTerminal,
} from './terminal-profiles';

function preferredTerminal(env: NodeJS.ProcessEnv) {
  for (const hint of [
    env.TERM_PROGRAM,
    env.LC_TERMINAL,
    env.TERM,
    env.TERMINAL,
  ]) {
    const program = hint?.toLowerCase();
    if (!program) continue;
    if (program.includes('iterm')) return 'iTerm2';
    if (program.includes('apple_terminal')) return 'Terminal';
    if (program.includes('ghostty')) return 'Ghostty';
    if (program.includes('kitty')) return 'kitty';
    if (program.includes('alacritty')) return 'Alacritty';
    if (program.includes('wezterm')) return 'WezTerm';
  }

  if (env.ITERM_SESSION_ID) return 'iTerm2';
  if (env.GHOSTTY_RESOURCES_DIR) return 'Ghostty';
  if (env.KITTY_WINDOW_ID) return 'kitty';
  if (env.ALACRITTY_WINDOW_ID) return 'Alacritty';
  if (env.WEZTERM_EXECUTABLE) return 'WezTerm';
  if (env.WT_SESSION) return 'Windows Terminal';

  return undefined;
}

/** Prefer the launch terminal. A desktop shortcut usually has no terminal environment. */
export async function readTerminalAppearance(
  home = homedir(),
  env = process.env,
  platform = process.platform,
): Promise<TerminalAppearance | null> {
  const config = env.XDG_CONFIG_HOME || join(home, '.config');
  const readers = new Map<string, () => Promise<TerminalAppearance | null>>();

  if (platform === 'win32' && env.LOCALAPPDATA) {
    const local = env.LOCALAPPDATA;
    readers.set('Windows Terminal', () => readWindowsTerminal(local));
  }

  readers.set('Ghostty', () => readGhosttyAppearance(home, env, platform));
  if (platform === 'darwin')
    readers.set('iTerm2', () =>
      macTerminalAppearance(home, 'iTerm2', env.ITERM_PROFILE),
    );
  readers.set('kitty', () =>
    readKitty(env.KITTY_CONFIG_DIRECTORY || join(config, 'kitty')),
  );

  readers.set('Alacritty', () => readAlacritty(home, env.APPDATA || config));
  readers.set('WezTerm', () => readWezTerm(home, config));
  if (platform === 'darwin')
    readers.set('Terminal', () => macTerminalAppearance(home, 'Terminal'));

  const preferred = preferredTerminal(env);
  const order = new Set([preferred, ...readers.keys()]);
  let fallback: TerminalAppearance | null = null;

  for (const source of order) {
    if (!source) continue;
    const read = readers.get(source);
    if (!read) continue;

    const appearance = await read().catch(() => null);
    if (!appearance) continue;
    // An empty Ghostty config can coexist with an unused macOS Basic profile.
    if (
      source === 'Terminal' &&
      fallback &&
      source !== preferred &&
      !appearance.colors
    )
      continue;
    if (source === preferred || Object.keys(appearance).length)
      return {source, ...appearance};
    fallback ??= {source};
  }

  return fallback;
}
