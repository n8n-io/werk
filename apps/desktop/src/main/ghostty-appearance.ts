import {homedir} from 'node:os';
import {join} from 'node:path';

import type {TerminalAppearance} from '@n8n-loop/protocol/host-api/types';

import {ANSI, namedTheme} from '../shared/terminal-themes';
import {readConfig} from './terminal-profiles';

const COLOR_KEYS = new Map([
  ['background', 'background'],
  ['foreground', 'foreground'],
  ['cursor-color', 'cursor'],
  ['cursor-text', 'cursorAccent'],
  ['selection-background', 'selectionBackground'],
  ['selection-foreground', 'selectionForeground'],
]);

function* entries(text: string): Generator<[string, string]> {
  for (const line of text.split('\n')) {
    const split = line.indexOf('=');
    if (split < 1) continue;
    const key = line.slice(0, split).trim();
    if (!/^[a-z-]+$/.test(key)) continue;
    const value = line.slice(split + 1).trim();

    yield [key, value.replace(/^"(.*)"$/, '$1')];
  }
}

function colorsFrom(text: string): Record<string, string> {
  const colors: Record<string, string> = {};

  for (const [key, value] of entries(text)) {
    const palette = key === 'palette' && /^(\d+)\s*=\s*(.*)$/.exec(value);
    const name = palette ? ANSI[Number(palette[1])] : COLOR_KEYS.get(key);
    const hex = (palette ? palette[2] : value)?.match(/^#?([\da-f]{6})$/i);
    if (name && hex) colors[name] = `#${hex[1]}`;
  }

  return colors;
}

async function readTheme(name: string, dirs: string[]): Promise<string> {
  // The terminal uses the dark variant when Ghostty specifies two themes.
  const theme = /(?:^|,)\s*dark:([^,]+)/.exec(name)?.[1]?.trim() ?? name;
  if (!theme || /[/\\\0]/.test(theme) || theme === '.' || theme === '..')
    return '';

  for (const dir of dirs) {
    const text = await readConfig(join(dir, 'themes', theme));
    if (text) return text;
  }

  return '';
}

function resourceDirs(
  home: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string[] {
  const resources = env.GHOSTTY_RESOURCES_DIR
    ? [env.GHOSTTY_RESOURCES_DIR]
    : [];

  if (platform === 'darwin') {
    for (const root of ['/Applications', join(home, 'Applications')]) {
      resources.push(
        join(root, 'Ghostty.app', 'Contents', 'Resources', 'ghostty'),
      );
    }
  } else if (platform === 'linux') {
    resources.push(
      join(home, '.local/share/ghostty'),
      '/usr/local/share/ghostty',
      '/usr/share/ghostty',
    );
  }

  return resources;
}

/** Read appearance keys only. Do not run Ghostty or pass shell commands to the renderer. */
export async function readGhosttyAppearance(
  home = homedir(),
  env = process.env,
  platform = process.platform,
): Promise<TerminalAppearance | null> {
  const config =
    env.XDG_CONFIG_HOME ||
    (platform === 'win32' && env.LOCALAPPDATA) ||
    join(home, '.config');

  const dirs = [join(config, 'ghostty')];
  if (platform === 'darwin')
    dirs.push(
      join(home, 'Library', 'Application Support', 'com.mitchellh.ghostty'),
    );

  const files = dirs.flatMap(dir =>
    ['config', 'config.ghostty'].map(name => join(dir, name)),
  );

  const text = (await Promise.all(files.map(readConfig))).join('\n');
  if (!text.trim()) return null;
  const settings = new Map<string, string>();

  for (const [key, value] of entries(text)) {
    if (key === 'font-family' && settings.get(key) && value) continue;
    settings.set(key, value);
  }

  const name = settings.get('theme') ?? '';
  const theme = await readTheme(name, [
    ...dirs,
    ...resourceDirs(home, env, platform),
  ]);

  const colors = {
    ...(!theme && namedTheme(name)),
    ...colorsFrom(theme + '\n' + text),
  };

  const result: TerminalAppearance = {};
  if (Object.keys(colors).length) result.colors = colors;

  readOptions(settings, result);

  return result;
}

function readOptions(
  settings: Map<string, string>,
  result: TerminalAppearance,
): void {
  const family = settings.get('font-family');
  if (family) result.fontFamily = family.slice(0, 300);
  const size = Number(settings.get('font-size'));
  if (Number.isFinite(size) && size > 0) result.fontSize = size;
  const height = /^\+?(\d+(?:\.\d+)?)%$/.exec(
    settings.get('adjust-cell-height') ?? '',
  );

  if (height) result.lineHeight = 1 + Number(height[1]) / 100;
  const cursor = settings.get('cursor-style');
  if (cursor === 'block' || cursor === 'bar' || cursor === 'underline')
    result.cursorStyle = cursor;
  const blink = settings.get('cursor-style-blink');
  if (blink === 'true' || blink === 'false')
    result.cursorBlink = blink === 'true';

  const weight = Number(settings.get('font-weight'));
  if (weight >= 100 && weight <= 900) result.fontWeight = weight;
  const contrast = Number(settings.get('minimum-contrast'));
  if (contrast >= 1 && contrast <= 21) result.minimumContrastRatio = contrast;
  const hide = settings.get('mouse-hide-while-typing');
  if (hide === 'true' || hide === 'false') result.hidePointer = hide === 'true';

  for (const [key, field] of [
    ['window-padding-x', 'paddingX'],
    ['window-padding-y', 'paddingY'],
  ] as const) {
    const pair = /^(\d+)(?:\s*,\s*(\d+))?$/.exec(settings.get(key) ?? '');
    if (pair)
      result[field] = Math.round(
        (Number(pair[1]) + Number(pair[2] ?? pair[1])) / 2,
      );
  }
}
