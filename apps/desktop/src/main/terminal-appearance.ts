import {homedir} from 'node:os';
import {join} from 'node:path';

import type {
  TerminalAppearance,
  TerminalAppearanceCatalog,
} from '@n8n-werk/protocol/host-api/types';

import {readGhosttyProfile, withGhosttyDefaults} from './ghostty-appearance';
import {macTerminalProfile} from './mac-terminal-appearance';
import {
  type DetectedProfile,
  readAlacritty,
  readKitty,
  readVsCodeTerminal,
  readWarpTerminal,
  readWezTerm,
  readWindowsTerminal,
  readZedTerminal,
} from './terminal-profiles';

function preferredTerminal(env: NodeJS.ProcessEnv): string | undefined {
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
    if (program.includes('warp')) return 'Warp';
    if (program.includes('cursor')) return 'Cursor';
    if (program.includes('vscode'))
      return env.CURSOR_TRACE_ID ? 'Cursor' : 'VS Code';
    if (program.includes('zed')) return 'Zed';
  }

  if (env.ITERM_SESSION_ID) return 'iTerm2';
  if (env.GHOSTTY_RESOURCES_DIR) return 'Ghostty';
  if (env.KITTY_WINDOW_ID) return 'kitty';
  if (env.ALACRITTY_WINDOW_ID) return 'Alacritty';
  if (env.WEZTERM_EXECUTABLE) return 'WezTerm';
  if (env.WT_SESSION) return 'Windows Terminal';
  if (env.WARP_IS_LOCAL_SHELL_SESSION) return 'Warp';
  if (env.ZED_TERM) return 'Zed';
  if (env.CURSOR_TRACE_ID) return 'Cursor';
  if (env.VSCODE_INJECTION) return 'VS Code';

  return undefined;
}

function editorConfigDir(
  app: 'Code' | 'Cursor',
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string {
  if (platform === 'darwin')
    return join(
      home,
      'Library',
      'Application Support',
      app,
      'User',
      'settings.json',
    );
  if (platform === 'win32' && env.APPDATA)
    return join(env.APPDATA, app, 'User', 'settings.json');

  return join(
    env.XDG_CONFIG_HOME || join(home, '.config'),
    app,
    'User',
    'settings.json',
  );
}

interface Candidate extends DetectedProfile {
  source: string;
}

/**
 * Discover all configured terminals on this machine in parallel and rank them:
 * 1. The terminal that launched Loop (when launched from a shell)
 * 2. Customized terminal configs ordered by most recent modification time
 * 3. Uncustomized / default terminal configs ordered by most recent modification time
 */
export async function readTerminalAppearanceCatalog(
  home = homedir(),
  env = process.env,
  platform = process.platform,
): Promise<TerminalAppearanceCatalog> {
  const config = env.XDG_CONFIG_HOME || join(home, '.config');
  const readers: [string, () => Promise<DetectedProfile | null>][] = [];

  if (platform === 'win32' && env.LOCALAPPDATA) {
    const local = env.LOCALAPPDATA;
    readers.push(['Windows Terminal', () => readWindowsTerminal(local)]);
  }

  readers.push(['Ghostty', () => readGhosttyProfile(home, env, platform)]);

  if (platform === 'darwin') {
    readers.push([
      'iTerm2',
      () => macTerminalProfile(home, 'iTerm2', env.ITERM_PROFILE),
    ]);
  }

  readers.push([
    'kitty',
    () => readKitty(env.KITTY_CONFIG_DIRECTORY || join(config, 'kitty')),
  ]);

  readers.push(['Alacritty', () => readAlacritty(home, env.APPDATA || config)]);
  readers.push(['WezTerm', () => readWezTerm(home, config)]);
  readers.push(['Warp', () => readWarpTerminal(home, config)]);
  readers.push(['Zed', () => readZedTerminal(config)]);
  readers.push([
    'Cursor',
    () =>
      readVsCodeTerminal(
        editorConfigDir('Cursor', home, env, platform),
        'Cursor',
      ),
  ]);

  readers.push([
    'VS Code',
    () =>
      readVsCodeTerminal(
        editorConfigDir('Code', home, env, platform),
        'VS Code',
      ),
  ]);

  if (platform === 'darwin') {
    readers.push(['Terminal', () => macTerminalProfile(home, 'Terminal')]);
  }

  const settled = await Promise.all(
    readers.map(async ([source, read]): Promise<Candidate | null> => {
      try {
        const detected = await read();
        if (!detected) return null;

        const appearance =
          source === 'Ghostty'
            ? withGhosttyDefaults(detected.appearance)
            : detected.appearance;

        return {
          source,
          appearance: {source, ...appearance},
          mtimeMs: detected.mtimeMs,
          customized: detected.customized,
        };
      } catch {
        return null;
      }
    }),
  );

  const candidates = settled.filter((item): item is Candidate => item !== null);
  const preferred = preferredTerminal(env);

  candidates.sort((a, b) => {
    const aPreferred = a.source === preferred ? 1 : 0;
    const bPreferred = b.source === preferred ? 1 : 0;
    if (aPreferred !== bPreferred) return bPreferred - aPreferred;

    // Dedicated terminals rank ahead of editor-embedded terminals when both are unpreferred ties,
    // while recency still decides between customized configs.
    const aCustom = a.customized ? 1 : 0;
    const bCustom = b.customized ? 1 : 0;
    if (aCustom !== bCustom) return bCustom - aCustom;

    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;

    return a.source.localeCompare(b.source);
  });

  const profiles = candidates.map(c => c.appearance);

  return {
    profiles,
    recommended: profiles[0]?.source ?? null,
  };
}

/** Return the single highest-ranked local terminal appearance, or null if none is found. */
export async function readTerminalAppearance(
  home = homedir(),
  env = process.env,
  platform = process.platform,
): Promise<TerminalAppearance | null> {
  const catalog = await readTerminalAppearanceCatalog(home, env, platform);

  return catalog.profiles[0] ?? null;
}
