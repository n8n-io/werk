import {readFile, stat} from 'node:fs/promises';
import {join} from 'node:path';

import {parseJsonc, parseToml} from '@n8n-loop/host/desktop';
import type {TerminalAppearance} from '@n8n-loop/protocol/host-api/types';

import {ANSI, namedTheme} from '../shared/terminal-themes';

export async function readConfig(path: string): Promise<string> {
  try {
    const file = await stat(path);
    if (file.isFile() && file.size <= 256 * 1024)
      return await readFile(path, 'utf8');
  } catch {
    // Each location is optional.
  }

  return '';
}

async function firstConfig(...paths: string[]) {
  for (const path of paths) {
    const text = await readConfig(path);
    if (text.trim()) return text;
  }

  return '';
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function color(profile: TerminalAppearance, name: string, value: unknown) {
  if (typeof value !== 'string' || !/^(?:#|0x)[\da-f]{6}$/i.test(value)) return;
  (profile.colors ??= {})[name] = '#' + value.slice(-6);
}

function profile(family: unknown, size: unknown, shape?: unknown) {
  const result: TerminalAppearance = {};
  if (typeof family === 'string' && family.trim() && family !== 'monospace')
    result.fontFamily = family.trim().slice(0, 300);
  if (typeof size === 'number' && Number.isFinite(size) && size > 0)
    result.fontSize = size;

  if (typeof shape === 'string') {
    const style = shape.toLowerCase();
    if (style === 'beam' || style === 'bar') result.cursorStyle = 'bar';
    if (style === 'block' || style === 'filledbox')
      result.cursorStyle = 'block';
    if (style === 'underline' || style === 'underscore')
      result.cursorStyle = 'underline';
  }

  return result;
}

export async function readKitty(
  dir: string,
): Promise<TerminalAppearance | null> {
  let text = await readConfig(join(dir, 'kitty.conf'));
  if (!text) return null;
  // The kitty theme picker writes this include. Do not follow arbitrary includes.
  const include = /^\s*include[ \t]+current-theme\.conf[ \t]*$/m;

  if (include.test(text)) {
    const theme = await readConfig(join(dir, 'current-theme.conf'));
    text = text.replace(include, () => theme);
  }

  const fields = new Map<string, string>();

  for (const line of text.split('\n')) {
    const match = /^\s*(\w+)\s+(.+?)\s*$/.exec(line);
    if (match?.[1] && match[2]) fields.set(match[1], match[2]);
  }

  const font = fields.get('font_family') ?? '';
  const family = /^(?:family=)?"([^"]+)"/.exec(font)?.[1] ?? font;
  const result = profile(
    family,
    Number(fields.get('font_size')),
    fields.get('cursor_shape'),
  );

  for (const key of ['background', 'foreground', 'cursor'])
    color(result, key, fields.get(key));
  color(result, 'cursorAccent', fields.get('cursor_text_color'));
  color(result, 'selectionBackground', fields.get('selection_background'));
  color(result, 'selectionForeground', fields.get('selection_foreground'));
  ANSI.forEach((key, i) => color(result, key, fields.get('color' + i)));

  return result;
}

export async function readAlacritty(
  home: string,
  config: string,
): Promise<TerminalAppearance | null> {
  const text = await firstConfig(
    join(config, 'alacritty/alacritty.toml'),
    join(config, 'alacritty.toml'),
    join(home, '.alacritty.toml'),
  );

  if (!text) return null;

  const data = parseToml(text);
  const font = record(data.font);
  const style = record(data.cursor).style;
  const result = profile(
    record(font.normal).family,
    font.size,
    record(style).shape ?? style,
  );

  const colors = record(data.colors);
  const primary = record(colors.primary);
  color(result, 'foreground', primary.foreground);
  color(result, 'background', primary.background);
  color(result, 'cursor', record(colors.cursor).cursor);
  color(result, 'cursorAccent', record(colors.cursor).text);
  color(result, 'selectionBackground', record(colors.selection).background);
  color(result, 'selectionForeground', record(colors.selection).text);
  ANSI.forEach((key, i) =>
    color(
      result,
      key,
      record(i < 8 ? colors.normal : colors.bright)[ANSI[i % 8] ?? key],
    ),
  );

  const padding = record(record(data.window).padding);
  if (typeof padding.x === 'number') result.paddingX = padding.x;
  if (typeof padding.y === 'number') result.paddingY = padding.y;

  return result;
}

export async function readWezTerm(
  home: string,
  config: string,
): Promise<TerminalAppearance | null> {
  const text = await firstConfig(
    join(config, 'wezterm/wezterm.lua'),
    join(home, '.wezterm.lua'),
  );

  if (!text) return null;

  // Read literal assignments only. Never evaluate Lua.
  const data = text.replace(/^\s*--.*$/gm, '');
  const font =
    /^\s*(?:config\.)?font\s*=\s*wezterm\.font\s*\(?\s*["']([^"'\n]+)["']/m.exec(
      data,
    );

  const size = /^\s*(?:config\.)?font_size\s*=\s*([\d.]+)/m.exec(data);
  const height = /^\s*(?:config\.)?line_height\s*=\s*([\d.]+)/m.exec(data);
  const scheme = /^\s*(?:config\.)?color_scheme\s*=\s*["']([^"'\n]+)["']/m.exec(
    data,
  );

  const result = profile(font?.[1], Number(size?.[1]));
  if (Number(height?.[1]) > 0) result.lineHeight = Number(height?.[1]);
  const colors = namedTheme(scheme?.[1] ?? '');
  if (colors) result.colors = colors;

  return result;
}

export async function readWindowsTerminal(
  local: string,
): Promise<TerminalAppearance | null> {
  const text = await firstConfig(
    join(
      local,
      'Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json',
    ),
    join(local, 'Microsoft/Windows Terminal/settings.json'),
    join(
      local,
      'Packages/Microsoft.WindowsTerminalPreview_8wekyb3d8bbwe/LocalState/settings.json',
    ),
  );

  if (!text) return null;

  const data = record(parseJsonc(text));
  const profiles = record(data.profiles);
  const defaults = record(profiles.defaults);
  const list = Array.isArray(profiles.list) ? profiles.list.map(record) : [];
  const active = list.find(item => item.guid === data.defaultProfile) ?? {};
  const settings = {...defaults, ...active};
  const font = {...record(defaults.font), ...record(active.font)};
  const result = profile(font.face, font.size, settings.cursorShape);
  const name = record(settings.colorScheme).dark ?? settings.colorScheme;
  const schemes = Array.isArray(data.schemes) ? data.schemes.map(record) : [];
  const scheme = schemes.find(s => s.name === name);

  if (typeof name === 'string') {
    const palette = namedTheme(name);
    if (palette) result.colors = {...palette};
  }

  const values = {...scheme, ...settings};
  for (const key of [
    ...ANSI,
    'foreground',
    'background',
    'selectionBackground',
  ])
    color(result, key, values[key]);
  color(result, 'cursor', values.cursorColor);

  return result;
}
