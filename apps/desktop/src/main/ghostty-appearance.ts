import {homedir} from 'node:os';
import {dirname, join, resolve} from 'node:path';

import type {TerminalAppearance} from '@n8n-werk/protocol/host-api/types';

import {ANSI, GHOSTTY_DARK, namedTheme} from '../shared/terminal-themes';
import {parseGhosttyKeybinds} from './terminal-key-parsers';
import {
  type DetectedProfile,
  parseFontWeight,
  readConfigFile,
  readLocalTheme,
  resolveSafeInclude,
} from './terminal-profiles';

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
    if (name && hex?.[1]) colors[name] = `#${hex[1].toLowerCase()}`;
  }

  return colors;
}

function parseThemeSpec(raw: string): {dark?: string; light?: string} {
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const dark = /(?:^|,)\s*dark:([^,]+)/.exec(trimmed)?.[1]?.trim();
  const light = /(?:^|,)\s*light:([^,]+)/.exec(trimmed)?.[1]?.trim();

  if (dark || light) return {dark, light};

  return {dark: trimmed};
}

async function readThemeFile(name: string, dirs: string[]): Promise<string> {
  if (!name || /[/\\\0]/.test(name) || name === '.' || name === '..') return '';

  for (const dir of dirs) {
    const text = await readLocalTheme(dir, name);
    if (text) return text;
  }

  return '';
}

async function resolveThemeColors(
  name: string | undefined,
  dirs: string[],
  overrides: Record<string, string>,
): Promise<Record<string, string>> {
  if (!name) return {...overrides};
  const fileText = await readThemeFile(name, dirs);
  const base = fileText ? colorsFrom(fileText) : (namedTheme(name) ?? {});

  return {...base, ...overrides};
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

async function loadGhosttyConfigText(
  rootDirs: string[],
  filePath: string,
  depth = 0,
  seen = new Set<string>(),
): Promise<{text: string; mtimeMs: number} | null> {
  const resolved = resolve(filePath);
  if (seen.has(resolved)) return null;
  seen.add(resolved);

  const file = await readConfigFile(resolved);
  if (!file) return null;

  let maxMtime = file.mtimeMs;
  if (depth >= 2) return {text: file.text, mtimeMs: maxMtime};

  // Ghostty reads all the settings in this file before it reads the included files.
  const parts = [file.text];

  for (const line of file.text.split('\n')) {
    const split = line.indexOf('=');
    const key = split > 0 ? line.slice(0, split).trim() : '';

    if (key === 'config-file') {
      const rawTarget = line
        .slice(split + 1)
        .trim()
        .replace(/^"(.*)"$/, '$1')
        .replace(/^\?/, '');

      let included: {text: string; mtimeMs: number} | null = null;

      for (const root of rootDirs) {
        const safe = await resolveSafeInclude(
          root,
          dirname(resolved),
          rawTarget,
        );

        if (safe) {
          included = await loadGhosttyConfigText(
            rootDirs,
            safe,
            depth + 1,
            seen,
          );

          if (included) break;
        }
      }

      if (included) {
        maxMtime = Math.max(maxMtime, included.mtimeMs);
        parts.push(included.text);
      }
    }
  }

  return {text: parts.join('\n'), mtimeMs: maxMtime};
}

/** Read appearance keys only. Do not run Ghostty or pass shell commands to the renderer. */
export async function readGhosttyProfile(
  home = homedir(),
  env = process.env,
  platform = process.platform,
): Promise<DetectedProfile | null> {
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

  const loaded = await Promise.all(
    files.map(file => loadGhosttyConfigText(dirs, file)),
  );

  const present = loaded.filter(
    (item): item is {text: string; mtimeMs: number} => item !== null,
  );

  const text = present.map(item => item.text).join('\n');
  if (!text.trim()) return null;

  const mtimeMs = Math.max(...present.map(item => item.mtimeMs));
  const settings = new Map<string, string>();
  let families: string[] = [];
  const fontFeatures: string[] = [];
  const fontVariations: string[] = [];
  const keybinds: string[] = [];

  for (const [key, value] of entries(text)) {
    if (key === 'font-family') {
      if (!value) families = [];
      else if (!families.includes(value)) families.push(value);
      continue;
    }

    if (key === 'font-feature') {
      if (value) fontFeatures.push(value);
      continue;
    }

    if (key === 'font-variation') {
      if (value) fontVariations.push(value);
      continue;
    }

    if (key === 'keybind') {
      if (value) keybinds.push(value);
      continue;
    }

    settings.set(key, value);
  }

  const themeDirs = [...dirs, ...resourceDirs(home, env, platform)];
  const spec = parseThemeSpec(settings.get('theme') ?? '');
  const explicitColors = colorsFrom(text);

  const darkColors = await resolveThemeColors(
    spec.dark,
    themeDirs,
    explicitColors,
  );

  const lightColors = spec.light
    ? await resolveThemeColors(spec.light, themeDirs, explicitColors)
    : {};

  const result: TerminalAppearance = {};
  if (Object.keys(darkColors).length) result.colors = darkColors;
  if (Object.keys(lightColors).length) result.lightColors = lightColors;

  readOptions(settings, families, fontFeatures, fontVariations, result);

  const parsedKeyBindings = parseGhosttyKeybinds(keybinds);
  if (parsedKeyBindings.length > 0) result.keyBindings = parsedKeyBindings;

  const customized = Object.keys(result).length > 0;

  return {
    appearance: result,
    mtimeMs,
    customized,
  };
}

/** Convenience helper returning the parsed Ghostty appearance (or null when unconfigured). */
export async function readGhosttyAppearance(
  home = homedir(),
  env = process.env,
  platform = process.platform,
): Promise<TerminalAppearance | null> {
  const detected = await readGhosttyProfile(home, env, platform);

  return detected ? detected.appearance : null;
}

/** Keep the Ghostty colors for keys that the profile does not set. */
export function withGhosttyDefaults(
  appearance: TerminalAppearance,
): TerminalAppearance {
  return {
    ...appearance,
    colors: {...GHOSTTY_DARK, ...appearance.colors},
  };
}

function readFontOptions(
  settings: Map<string, string>,
  families: string[],
  fontFeatures: string[],
  fontVariations: string[],
  result: TerminalAppearance,
): void {
  const [firstFamily] = families;

  if (families.length === 1 && firstFamily) {
    result.fontFamily = firstFamily.slice(0, 300);
  } else if (families.length > 1) {
    result.fontFamily = families
      .map(f => `"${f.replace(/"/g, '\\"')}"`)
      .join(', ')
      .slice(0, 300);
  }

  const size = Number(settings.get('font-size'));
  if (Number.isFinite(size) && size > 0) result.fontSize = size;

  const cellHeight = settings.get('adjust-cell-height')?.trim() ?? '';
  const pct = /^([+-]?\d+(?:\.\d+)?)%$/.exec(cellHeight);

  if (pct) {
    const ratio = 1 + Number(pct[1]) / 100;
    if (ratio >= 0.8 && ratio <= 2.5)
      result.lineHeight = Math.round(ratio * 100) / 100;
  } else if (/^[+-]?\d+(?:\.\d+)?$/.test(cellHeight)) {
    const ratio = 1 + Number(cellHeight) / (result.fontSize ?? 13);
    if (ratio >= 0.8 && ratio <= 2.5)
      result.lineHeight = Math.round(ratio * 100) / 100;
  }

  // Ghostty configures font weight via `font-variation = wght=NNN` or `font-style = Medium`.
  let weight: number | undefined;

  for (const variation of fontVariations) {
    const m = /^wght\s*=\s*(\d+(?:\.\d+)?)$/i.exec(variation.trim());
    if (m) weight = parseFontWeight(Number(m[1]));
  }

  weight ??= parseFontWeight(settings.get('font-style'));
  if (weight) result.fontWeight = weight;

  const boldWeight = parseFontWeight(settings.get('font-style-bold'));
  if (boldWeight) result.fontWeightBold = boldWeight;

  if (
    fontFeatures.some(f =>
      /(?:^|,)\s*(?:-calt|-liga|-dlig|calt=0|liga=0)\b/i.test(f),
    )
  ) {
    result.ligatures = false;
  }
}

function parseBoolFlag(
  value: string | undefined,
  truthy: string[],
  falsy: string[],
): boolean | undefined {
  const lower = value?.toLowerCase();
  if (!lower) return undefined;
  if (truthy.includes(lower)) return true;
  if (falsy.includes(lower)) return false;

  return undefined;
}

function readBehaviorOptions(
  settings: Map<string, string>,
  result: TerminalAppearance,
): void {
  const cursor = settings.get('cursor-style');
  if (cursor === 'block' || cursor === 'bar' || cursor === 'underline')
    result.cursorStyle = cursor;

  const blink = parseBoolFlag(
    settings.get('cursor-style-blink'),
    ['true'],
    ['false'],
  );

  if (blink !== undefined) result.cursorBlink = blink;

  const contrast = Number(settings.get('minimum-contrast'));
  if (contrast >= 1 && contrast <= 21) result.minimumContrastRatio = contrast;

  const hide = parseBoolFlag(
    settings.get('mouse-hide-while-typing'),
    ['true'],
    ['false'],
  );

  if (hide !== undefined) result.hidePointer = hide;

  const opt = parseBoolFlag(
    settings.get('macos-option-as-alt'),
    ['true', 'left', 'right'],
    ['false'],
  );

  if (opt !== undefined) result.macOptionIsMeta = opt;

  const copy = parseBoolFlag(
    settings.get('copy-on-select'),
    ['true', 'clipboard'],
    ['false'],
  );

  if (copy !== undefined) result.copyOnSelect = copy;

  const boldBright = parseBoolFlag(
    settings.get('bold-is-bright'),
    ['true'],
    ['false'],
  );

  if (boldBright !== undefined) result.drawBoldTextInBrightColors = boldBright;
  else if (settings.get('bold-color')?.toLowerCase() === 'bright')
    result.drawBoldTextInBrightColors = true;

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

function readOptions(
  settings: Map<string, string>,
  families: string[],
  fontFeatures: string[],
  fontVariations: string[],
  result: TerminalAppearance,
): void {
  readFontOptions(settings, families, fontFeatures, fontVariations, result);
  readBehaviorOptions(settings, result);
}
