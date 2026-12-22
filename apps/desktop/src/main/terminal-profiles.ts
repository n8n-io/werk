import {readFile, realpath, stat} from 'node:fs/promises';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

import {parseJsonc, parseToml} from '@n8n-werk/host/desktop';
import type {TerminalAppearance} from '@n8n-werk/protocol/host-api/types';

import {ANSI, namedTheme} from '../shared/terminal-themes';
import {
  parseAlacrittyKeybinds,
  parseKittyKeybinds,
  parseVsCodeKeybinds,
  parseWezTermKeybinds,
  parseWindowsTerminalKeybinds,
  parseZedKeybinds,
} from './terminal-key-parsers';

export interface ConfigFile {
  text: string;
  mtimeMs: number;
  path: string;
}

export interface DetectedProfile {
  appearance: TerminalAppearance;
  mtimeMs: number;
  /** True when the user explicitly configured at least one visual or behavior field. */
  customized: boolean;
}

const MAX_CONFIG_BYTES = 256 * 1024;

export async function readConfigFile(path: string): Promise<ConfigFile | null> {
  try {
    const file = await stat(path);

    if (file.isFile() && file.size <= MAX_CONFIG_BYTES) {
      const text = await readFile(path, 'utf8');

      return {text, mtimeMs: file.mtimeMs, path};
    }
  } catch {
    // Each location is optional.
  }

  return null;
}

function inside(root: string, file: string): boolean {
  const rel = relative(root, file);

  return (
    rel !== '' &&
    rel !== '..' &&
    !rel.startsWith('..' + sep) &&
    !isAbsolute(rel)
  );
}

/** A config folder can be a link. Keep all included files inside its real location. */
async function localFile(
  root: string,
  candidate: string,
  subdir = '',
): Promise<string | null> {
  try {
    const folder = join(await realpath(root), subdir);

    // A nested include can use the resolved path of its parent.
    if (!inside(join(root, subdir), candidate) && !inside(folder, candidate))
      return null;
    const file = await realpath(candidate);

    return inside(folder, file) ? file : null;
  } catch {
    return null;
  }
}

export async function readLocalTheme(
  root: string,
  name: string,
): Promise<string> {
  const file = await localFile(root, resolve(root, 'themes', name), 'themes');

  return file ? ((await readConfigFile(file))?.text ?? '') : '';
}

async function firstConfigFile(...paths: string[]): Promise<ConfigFile | null> {
  for (const path of paths) {
    const file = await readConfigFile(path);
    if (file && file.text.trim()) return file;
  }

  return null;
}

export async function resolveSafeInclude(
  rootDir: string,
  baseDir: string,
  target: string,
  home?: string,
): Promise<string | null> {
  const cleaned = target.trim().replace(/^["'](.*)["']$/, '$1');
  if (!cleaned || cleaned.includes('\0')) return null;

  const expanded =
    home && cleaned.startsWith('~/') ? join(home, cleaned.slice(2)) : cleaned;

  return localFile(rootDir, resolve(baseDir, expanded));
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function setColor(
  target: Record<string, string>,
  name: string,
  value: unknown,
): void {
  if (typeof value !== 'string') return;
  const match = /^(?:#|0x)?([\da-f]{6})$/i.exec(value.trim());
  if (!match?.[1]) return;
  target[name] = '#' + match[1].toLowerCase();
}

function color(profile: TerminalAppearance, name: string, value: unknown) {
  if (typeof value !== 'string' || !/^(?:#|0x)[\da-f]{6}$/i.test(value.trim()))
    return;
  (profile.colors ??= {})[name] = '#' + value.trim().slice(-6).toLowerCase();
}

const NAMED_WEIGHTS: Record<string, number> = {
  thin: 100,
  hairline: 100,
  extralight: 200,
  ultralight: 200,
  light: 300,
  normal: 400,
  regular: 400,
  book: 400,
  medium: 500,
  semibold: 600,
  demibold: 600,
  bold: 700,
  extrabold: 800,
  ultrabold: 800,
  black: 900,
  heavy: 900,
};

export function parseFontWeight(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) {
    if (value >= 100 && value <= 900) return Math.round(value / 100) * 100;

    return undefined;
  }

  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  const numeric = Number(trimmed);
  if (Number.isFinite(numeric) && numeric >= 100 && numeric <= 900)
    return Math.round(numeric / 100) * 100;

  const key = trimmed.toLowerCase().replace(/[\s_-]+/g, '');

  return NAMED_WEIGHTS[key];
}

function parseCursorStyle(
  shape: unknown,
): TerminalAppearance['cursorStyle'] | undefined {
  if (typeof shape !== 'string') return undefined;
  const style = shape.trim().toLowerCase();
  if (style === 'beam' || style === 'bar' || style === 'line') return 'bar';
  if (
    style === 'block' ||
    style === 'filledbox' ||
    style === 'vintage' ||
    style === 'doubleunderscore'
  )
    return 'block';
  if (style === 'underline' || style === 'underscore') return 'underline';

  return undefined;
}

function profile(family: unknown, size: unknown, shape?: unknown) {
  const result: TerminalAppearance = {};

  if (typeof family === 'string') {
    const cleaned = family.trim();

    if (
      cleaned &&
      cleaned.toLowerCase() !== 'monospace' &&
      cleaned.toLowerCase() !== 'auto'
    ) {
      result.fontFamily = cleaned.slice(0, 300);
    }
  }

  if (typeof size === 'number' && Number.isFinite(size) && size > 0)
    result.fontSize = size;

  const cursorStyle = parseCursorStyle(shape);
  if (cursorStyle) result.cursorStyle = cursorStyle;

  return result;
}

function isCustomized(appearance: TerminalAppearance): boolean {
  return Object.keys(appearance).some(key => key !== 'source');
}

async function expandKittyIncludes(
  rootDir: string,
  filePath: string,
  text: string,
  depth = 0,
  seen = new Set<string>(),
): Promise<{text: string; mtimeMs: number}> {
  if (depth >= 2) return {text, mtimeMs: 0};
  const lines = text.split('\n');
  const out: string[] = [];
  let maxMtime = 0;

  for (const line of lines) {
    const match = /^\s*include[ \t]+(.+?)\s*$/.exec(line);

    if (match?.[1]) {
      const target = await resolveSafeInclude(
        rootDir,
        dirname(filePath),
        match[1],
      );

      if (target && !seen.has(target)) {
        seen.add(target);
        const included = await readConfigFile(target);

        if (included) {
          maxMtime = Math.max(maxMtime, included.mtimeMs);
          const nested = await expandKittyIncludes(
            rootDir,
            target,
            included.text,
            depth + 1,
            seen,
          );

          maxMtime = Math.max(maxMtime, nested.mtimeMs);
          out.push(nested.text);
          continue;
        }
      }
    }

    out.push(line);
  }

  return {text: out.join('\n'), mtimeMs: maxMtime};
}

function parsePaddingNumbers(
  raw: string,
  separator: RegExp | string,
  verticalFirst: boolean,
  result: TerminalAppearance,
): void {
  const [first, second] = raw
    .split(separator)
    .map(s => Number(s.trim()))
    .filter(n => Number.isFinite(n) && n >= 0);

  if (first === undefined) return;

  if (second === undefined) {
    result.paddingX = Math.round(first);
    result.paddingY = Math.round(first);
  } else if (verticalFirst) {
    result.paddingY = Math.round(first);
    result.paddingX = Math.round(second);
  } else {
    result.paddingX = Math.round(first);
    result.paddingY = Math.round(second);
  }
}

function matchBoolOption(
  raw: string | undefined,
  truthy: string[],
  falsy: string[],
): boolean | undefined {
  const val = raw?.toLowerCase();
  if (!val) return undefined;
  if (truthy.includes(val)) return true;
  if (falsy.includes(val)) return false;

  return undefined;
}

function applyKittyBehavior(
  fields: Map<string, string>,
  result: TerminalAppearance,
): void {
  const blink = fields.get('cursor_blink_interval');

  if (blink !== undefined) {
    const n = Number(blink.split(/\s+/)[0]);
    if (Number.isFinite(n)) result.cursorBlink = n !== 0;
  }

  const padding = fields.get('window_padding_width');
  if (padding) parsePaddingNumbers(padding, /\s+/, true, result);

  const opt = matchBoolOption(
    fields.get('macos_option_as_alt'),
    ['yes', 'true', 'both', 'left', 'right'],
    ['no', 'false'],
  );

  if (opt !== undefined) result.macOptionIsMeta = opt;

  const copy = matchBoolOption(
    fields.get('copy_on_select'),
    ['yes', 'true', 'clipboard'],
    ['no', 'false'],
  );

  if (copy !== undefined) result.copyOnSelect = copy;

  const scrollback = Number(fields.get('scrollback_lines'));
  if (Number.isFinite(scrollback) && scrollback > 0)
    result.scrollback = Math.round(scrollback);

  const ligs = matchBoolOption(
    fields.get('disable_ligatures'),
    ['never'],
    ['always'],
  );

  if (ligs !== undefined) result.ligatures = ligs;
}

export async function readKitty(dir: string): Promise<DetectedProfile | null> {
  const mainFile = await readConfigFile(join(dir, 'kitty.conf'));
  if (!mainFile) return null;

  const expanded = await expandKittyIncludes(
    dir,
    mainFile.path,
    mainFile.text,
    0,
    new Set([resolve(mainFile.path)]),
  );

  const fields = new Map<string, string>();

  for (const line of expanded.text.split('\n')) {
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

  applyKittyBehavior(fields, result);

  for (const key of ['background', 'foreground', 'cursor'])
    color(result, key, fields.get(key));
  color(result, 'cursorAccent', fields.get('cursor_text_color'));
  color(result, 'selectionBackground', fields.get('selection_background'));
  color(result, 'selectionForeground', fields.get('selection_foreground'));
  ANSI.forEach((key, i) => color(result, key, fields.get('color' + i)));

  const kittyKeys = parseKittyKeybinds(expanded.text);
  if (kittyKeys.length > 0) result.keyBindings = kittyKeys;

  return {
    appearance: result,
    mtimeMs: Math.max(mainFile.mtimeMs, expanded.mtimeMs),
    customized: isCustomized(result),
  };
}

function deepMerge(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {...base};

  for (const [key, value] of Object.entries(override)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      merged[key] &&
      typeof merged[key] === 'object' &&
      !Array.isArray(merged[key])
    ) {
      merged[key] = deepMerge(
        merged[key] as Record<string, unknown>,
        value as Record<string, unknown>,
      );
    } else {
      merged[key] = value;
    }
  }

  return merged;
}

async function loadAlacrittyToml(
  rootDir: string,
  file: ConfigFile,
  home: string,
  depth = 0,
  seen = new Set<string>(),
): Promise<{data: Record<string, unknown>; mtimeMs: number}> {
  const parsed = record(parseToml(file.text));
  let mtimeMs = file.mtimeMs;
  if (depth >= 2) return {data: parsed, mtimeMs};

  const generalImports = record(parsed.general).import;
  const topImports = parsed.import;
  const imports = [
    ...(Array.isArray(generalImports) ? generalImports : []),
    ...(Array.isArray(topImports) ? topImports : []),
  ].filter((item): item is string => typeof item === 'string');

  let merged: Record<string, unknown> = {};

  for (const entry of imports.slice(0, 12)) {
    const target = await resolveSafeInclude(
      rootDir,
      dirname(file.path),
      entry,
      home,
    );

    if (!target || seen.has(target)) continue;
    seen.add(target);
    const imported = await readConfigFile(target);
    if (!imported) continue;

    try {
      const sub = await loadAlacrittyToml(
        rootDir,
        imported,
        home,
        depth + 1,
        seen,
      );

      mtimeMs = Math.max(mtimeMs, sub.mtimeMs);
      merged = deepMerge(merged, sub.data);
    } catch {
      // Ignore malformed imported theme files.
    }
  }

  return {data: deepMerge(merged, parsed), mtimeMs};
}

function applyAlacrittyBehavior(
  data: Record<string, unknown>,
  result: TerminalAppearance,
): void {
  const window = record(data.window);
  const padding = record(window.padding);
  if (typeof padding.x === 'number') result.paddingX = padding.x;
  if (typeof padding.y === 'number') result.paddingY = padding.y;

  if (typeof window.option_as_alt === 'string') {
    const opt = window.option_as_alt.toLowerCase();
    if (opt === 'none') result.macOptionIsMeta = false;
    else if (opt === 'onlyleft' || opt === 'onlyright' || opt === 'both')
      result.macOptionIsMeta = true;
  }

  const selection = record(data.selection);
  if (typeof selection.save_to_clipboard === 'boolean')
    result.copyOnSelect = selection.save_to_clipboard;

  const scrolling = record(data.scrolling);
  if (
    typeof scrolling.history === 'number' &&
    Number.isFinite(scrolling.history) &&
    scrolling.history > 0
  )
    result.scrollback = Math.round(scrolling.history);
}

export async function readAlacritty(
  home: string,
  config: string,
): Promise<DetectedProfile | null> {
  const file = await firstConfigFile(
    join(config, 'alacritty/alacritty.toml'),
    join(config, 'alacritty.toml'),
    join(home, '.alacritty.toml'),
  );

  if (!file) return null;

  const rootDir = dirname(file.path);
  const {data, mtimeMs} = await loadAlacrittyToml(
    rootDir,
    file,
    home,
    0,
    new Set([resolve(file.path)]),
  );

  const font = record(data.font);
  const normalFont = record(font.normal);
  const boldFont = record(font.bold);
  const style = record(data.cursor).style;
  const result = profile(
    normalFont.family,
    font.size,
    record(style).shape ?? style,
  );

  const weight = parseFontWeight(normalFont.style);
  if (weight) result.fontWeight = weight;
  const boldWeight = parseFontWeight(boldFont.style);
  if (boldWeight) result.fontWeightBold = boldWeight;

  const offsetY = record(font.offset).y;

  if (
    typeof offsetY === 'number' &&
    Number.isFinite(offsetY) &&
    offsetY > 0 &&
    result.fontSize
  ) {
    result.lineHeight = Math.round((1 + offsetY / result.fontSize) * 100) / 100;
  }

  const blinking = record(style).blinking;

  if (typeof blinking === 'string') {
    const b = blinking.toLowerCase();
    if (b === 'never' || b === 'off') result.cursorBlink = false;
    else if (b === 'on' || b === 'always') result.cursorBlink = true;
  }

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

  if (typeof colors.draw_bold_text_with_bright_colors === 'boolean')
    result.drawBoldTextInBrightColors =
      colors.draw_bold_text_with_bright_colors;

  applyAlacrittyBehavior(data, result);

  const alacrittyKeys = parseAlacrittyKeybinds(data);
  if (alacrittyKeys.length > 0) result.keyBindings = alacrittyKeys;

  return {
    appearance: result,
    mtimeMs,
    customized: isCustomized(result),
  };
}

/** Remove Lua comments before reading values. Keep comment markers inside strings. */
function stripWezTermComments(text: string): string {
  const stringsAndComments =
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|(?:--)?\[(=*)\[[\s\S]*?\]\1\]|--[^\r\n]*/g;

  return text.replace(stringsAndComments, token =>
    token.startsWith('--') ? ' ' : token,
  );
}

/** Read the terminal font. Ignore font fields in window_frame and font_rules. */
function wezTermFontExpression(data: string): string {
  // Keep the location of each literal font assignment.
  const tokens =
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\[(=*)\[[\s\S]*?\]\1\]|\w+|\S/g;

  const fonts = new Map<string, number>();
  let returned = 'config';
  let table: string | undefined;
  let depth = 0;
  const recent: string[] = [];

  for (const match of data.matchAll(tokens)) {
    const token = match[0];
    const [prev, before, owner, prefix] = recent;

    // The final return selects a named config or a literal table.
    if (depth === 0 && prev === 'return') {
      if (token === '(') continue;
      returned = token;
    }

    if (token === '{') {
      if (depth === 0) {
        table = undefined;
        if (prev === 'return') table = '{';
        else if (prev === '=' && owner !== '.') table = before;
        if (table) fonts.delete(table);
      }

      depth++;
    } else if (token === '}') {
      depth--;
    } else if (token === '=' && prev === 'font') {
      if (depth === 1 && table && before !== '.') {
        fonts.set(table, match.index + 1);
      } else if (depth === 0 && before !== 'local' && prefix !== '.') {
        const name = before === '.' ? owner : 'config';
        if (name) fonts.set(name, match.index + 1);
      }
    }

    recent.unshift(token);
    if (recent.length > 4) recent.pop();
  }

  const start = fonts.get(returned);

  return start === undefined ? '' : data.slice(start).trimStart();
}

function extractWezTermFonts(data: string): {
  family?: string;
  weight?: number;
} {
  const font = wezTermFontExpression(data);

  // 1. wezterm.font_with_fallback({ "Font A", { family = "Font B", weight = "Medium" } })
  const fallbackBlock =
    /^wezterm\.font_with_fallback\s*\(\s*\{([\s\S]*?)\}\s*\)/.exec(font);

  if (fallbackBlock?.[1]) {
    const families: string[] = [];
    let weight: number | undefined;
    const itemRe =
      /\{\s*family\s*=\s*["']([^"'\n]+)["']([^}]*)\}|["']([^"'\n]+)["']/g;

    for (const match of fallbackBlock[1].matchAll(itemRe)) {
      const name = match[1] ?? match[3];
      if (name) families.push(name.trim());

      if (!weight && match[2]) {
        const w = /weight\s*=\s*["']?([A-Za-z0-9]+)["']?/.exec(match[2]);
        weight = parseFontWeight(w?.[1]);
      }
    }

    if (families.length) {
      return {
        family: families.map(f => `"${f.replace(/"/g, '\\"')}"`).join(', '),
        weight,
      };
    }
  }

  // 2. wezterm.font { family = "JetBrains Mono", weight = "Medium" } or wezterm.font({ ... })
  const tableMatch = /^wezterm\.font\s*\(?\s*\{([\s\S]*?)\}\s*\)?/.exec(font);

  if (tableMatch?.[1]) {
    const family = /family\s*=\s*["']([^"'\n]+)["']/.exec(tableMatch[1])?.[1];
    const w = /weight\s*=\s*["']?([A-Za-z0-9]+)["']?/.exec(tableMatch[1])?.[1];

    return {family, weight: parseFontWeight(w)};
  }

  // 3. wezterm.font("JetBrains Mono") or wezterm.font("JetBrains Mono", { weight = "Medium" })
  const simpleMatch =
    /^wezterm\.font\s*\(?\s*["']([^"'\n]+)["'](?:\s*,\s*\{([^}]*)\})?/.exec(
      font,
    );

  if (simpleMatch?.[1]) {
    const w = simpleMatch[2]
      ? /weight\s*=\s*["']?([A-Za-z0-9]+)["']?/.exec(simpleMatch[2])?.[1]
      : undefined;

    return {family: simpleMatch[1], weight: parseFontWeight(w)};
  }

  return {};
}

function extractWezTermColors(data: string): Record<string, string> {
  const block = /(?:config\.)?colors\s*=\s*\{([\s\S]*?)\n\s*\}/m.exec(data);
  if (!block?.[1]) return {};
  const body = block[1];
  const colors: Record<string, string> = {};

  const scalarMap: [string, string][] = [
    ['foreground', 'foreground'],
    ['background', 'background'],
    ['cursor_bg', 'cursor'],
    ['cursor_fg', 'cursorAccent'],
    ['selection_bg', 'selectionBackground'],
    ['selection_fg', 'selectionForeground'],
  ];

  for (const [luaKey, targetKey] of scalarMap) {
    const match = new RegExp(
      `\\b${luaKey}\\s*=\\s*["'](#?[\\da-f]{6})["']`,
      'i',
    ).exec(body);

    if (match?.[1]) setColor(colors, targetKey, match[1]);
  }

  const readList = (key: string, offset: number) => {
    const match = new RegExp(`\\b${key}\\s*=\\s*\\{([^}]*)\\}`, 'm').exec(body);
    if (!match?.[1]) return;
    const hexes = [...match[1].matchAll(/["'](#?[\da-f]{6})["']/gi)];
    hexes.slice(0, 8).forEach((m, i) => {
      const name = ANSI[offset + i];
      if (name && m[1]) setColor(colors, name, m[1]);
    });
  };

  readList('ansi', 0);
  readList('brights', 8);

  return colors;
}

function parseWezTermCursorShape(raw: string): string | undefined {
  if (raw.includes('bar')) return 'bar';
  if (raw.includes('underline')) return 'underline';
  if (raw.includes('block')) return 'block';

  return undefined;
}

function applyWezTermPadding(data: string, result: TerminalAppearance): void {
  const padBlock = /(?:config\.)?window_padding\s*=\s*\{([^}]*)\}/m.exec(data);
  if (!padBlock?.[1]) return;

  const left = /\bleft\s*=\s*(\d+)/.exec(padBlock[1])?.[1];
  const right = /\bright\s*=\s*(\d+)/.exec(padBlock[1])?.[1];
  const top = /\btop\s*=\s*(\d+)/.exec(padBlock[1])?.[1];
  const bottom = /\bbottom\s*=\s*(\d+)/.exec(padBlock[1])?.[1];

  if (left || right) {
    result.paddingX = Math.round(
      (Number(left ?? right) + Number(right ?? left)) / 2,
    );
  }

  if (top || bottom) {
    result.paddingY = Math.round(
      (Number(top ?? bottom) + Number(bottom ?? top)) / 2,
    );
  }
}

export async function readWezTerm(
  home: string,
  config: string,
): Promise<DetectedProfile | null> {
  const file = await firstConfigFile(
    join(config, 'wezterm/wezterm.lua'),
    join(home, '.wezterm.lua'),
  );

  if (!file) return null;

  // Read literal assignments only. Never evaluate Lua.
  const data = stripWezTermComments(file.text);
  const {family, weight} = extractWezTermFonts(data);
  const size = /^\s*(?:config\.)?font_size\s*=\s*([\d.]+)/m.exec(data);
  const height = /^\s*(?:config\.)?line_height\s*=\s*([\d.]+)/m.exec(data);
  const scheme = /^\s*(?:config\.)?color_scheme\s*=\s*["']([^"'\n]+)["']/m.exec(
    data,
  );

  const cursorRaw =
    /^\s*(?:config\.)?default_cursor_style\s*=\s*["']([^"'\n]+)["']/m
      .exec(data)?.[1]
      ?.toLowerCase() ?? '';

  const result = profile(
    family,
    Number(size?.[1]),
    parseWezTermCursorShape(cursorRaw),
  );

  if (weight) result.fontWeight = weight;
  if (cursorRaw.startsWith('blinking')) result.cursorBlink = true;
  else if (cursorRaw.startsWith('steady')) result.cursorBlink = false;

  if (Number(height?.[1]) > 0) result.lineHeight = Number(height?.[1]);

  const scrollback = /^\s*(?:config\.)?scrollback_lines\s*=\s*(\d+)/m.exec(
    data,
  );

  if (Number(scrollback?.[1]) > 0) result.scrollback = Number(scrollback?.[1]);

  const optLeft =
    /^\s*(?:config\.)?send_composed_key_when_left_alt_is_pressed\s*=\s*(true|false)/m.exec(
      data,
    );

  if (optLeft?.[1]) result.macOptionIsMeta = optLeft[1] === 'false';

  applyWezTermPadding(data, result);

  const baseColors = namedTheme(scheme?.[1] ?? '');
  const inlineColors = extractWezTermColors(data);
  const mergedColors = {...baseColors, ...inlineColors};
  if (Object.keys(mergedColors).length) result.colors = mergedColors;

  const wezKeys = parseWezTermKeybinds(data);
  if (wezKeys.length > 0) result.keyBindings = wezKeys;

  return {
    appearance: result,
    mtimeMs: file.mtimeMs,
    customized: isCustomized(result),
  };
}

function readWindowsScheme(
  name: unknown,
  schemes: Record<string, unknown>[],
  overrides: Record<string, unknown>,
): Record<string, string> | undefined {
  const out: Record<string, string> = {};

  function applyColors(source: Record<string, unknown>) {
    for (const key of ANSI) setColor(out, key, source[key]);
    setColor(out, 'magenta', source.purple);
    setColor(out, 'brightMagenta', source.brightPurple);
    for (const key of ['foreground', 'background', 'selectionBackground'])
      setColor(out, key, source[key]);
    setColor(out, 'cursor', source.cursorColor);
  }

  if (typeof name === 'string') {
    const builtIn = namedTheme(name);
    if (builtIn) Object.assign(out, builtIn);
    const custom = schemes.find(s => s.name === name);

    if (custom) applyColors(custom);
  }

  applyColors(overrides);

  return Object.keys(out).length ? out : undefined;
}

export async function readWindowsTerminal(
  local: string,
): Promise<DetectedProfile | null> {
  const file = await firstConfigFile(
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

  if (!file) return null;

  const data = record(parseJsonc(file.text));
  const profiles = record(data.profiles);
  const defaults = record(profiles.defaults);
  const list = Array.isArray(profiles.list) ? profiles.list.map(record) : [];
  const active = list.find(item => item.guid === data.defaultProfile) ?? {};
  const settings = {...defaults, ...active};
  const font = {...record(defaults.font), ...record(active.font)};
  const result = profile(font.face, font.size, settings.cursorShape);

  const weight = parseFontWeight(font.weight);
  if (weight) result.fontWeight = weight;
  const cellHeight = Number(font.cellHeight);
  if (Number.isFinite(cellHeight) && cellHeight > 0)
    result.lineHeight = cellHeight;

  if (typeof data.copyOnSelect === 'boolean')
    result.copyOnSelect = data.copyOnSelect;
  if (typeof settings.historySize === 'number' && settings.historySize > 0)
    result.scrollback = Math.round(settings.historySize);

  const intense = settings.intenseTextStyle;
  if (intense === 'none' || intense === 'bold')
    result.drawBoldTextInBrightColors = false;
  else if (intense === 'bright' || intense === 'all')
    result.drawBoldTextInBrightColors = true;

  if (typeof settings.padding === 'string') {
    parsePaddingNumbers(settings.padding, ',', false, result);
  }

  const schemes = Array.isArray(data.schemes) ? data.schemes.map(record) : [];
  const schemeSetting = settings.colorScheme;
  const darkName =
    typeof schemeSetting === 'string'
      ? schemeSetting
      : record(schemeSetting).dark;

  const lightName =
    typeof schemeSetting === 'object' && schemeSetting
      ? record(schemeSetting).light
      : undefined;

  const darkColors = readWindowsScheme(darkName, schemes, settings);
  if (darkColors) result.colors = darkColors;

  if (
    typeof lightName === 'string' &&
    lightName.trim() &&
    lightName !== darkName
  ) {
    const lightColors = readWindowsScheme(lightName, schemes, settings);
    if (lightColors) result.lightColors = lightColors;
  }

  const wtKeys = parseWindowsTerminalKeybinds(data);
  if (wtKeys.length > 0) result.keyBindings = wtKeys;

  return {
    appearance: result,
    mtimeMs: file.mtimeMs,
    customized: isCustomized(result),
  };
}

const VSCODE_COLOR_MAP: Record<string, string> = {
  'terminal.background': 'background',
  'terminal.foreground': 'foreground',
  'terminalCursor.foreground': 'cursor',
  'terminalCursor.background': 'cursorAccent',
  'terminal.selectionBackground': 'selectionBackground',
  'terminal.selectionForeground': 'selectionForeground',
  'terminal.ansiBlack': 'black',
  'terminal.ansiRed': 'red',
  'terminal.ansiGreen': 'green',
  'terminal.ansiYellow': 'yellow',
  'terminal.ansiBlue': 'blue',
  'terminal.ansiMagenta': 'magenta',
  'terminal.ansiCyan': 'cyan',
  'terminal.ansiWhite': 'white',
  'terminal.ansiBrightBlack': 'brightBlack',
  'terminal.ansiBrightRed': 'brightRed',
  'terminal.ansiBrightGreen': 'brightGreen',
  'terminal.ansiBrightYellow': 'brightYellow',
  'terminal.ansiBrightBlue': 'brightBlue',
  'terminal.ansiBrightMagenta': 'brightMagenta',
  'terminal.ansiBrightCyan': 'brightCyan',
  'terminal.ansiBrightWhite': 'brightWhite',
};

export async function readVsCodeTerminal(
  settingsPath: string,
  origin: 'VS Code' | 'Cursor' = 'VS Code',
): Promise<DetectedProfile | null> {
  const file = await readConfigFile(settingsPath);
  if (!file) return null;

  let data: Record<string, unknown>;

  try {
    data = record(parseJsonc(file.text));
  } catch {
    return null;
  }

  const result = profile(
    data['terminal.integrated.fontFamily'],
    data['terminal.integrated.fontSize'],
    data['terminal.integrated.cursorStyle'],
  );

  const lineHeight = data['terminal.integrated.lineHeight'];
  if (
    typeof lineHeight === 'number' &&
    Number.isFinite(lineHeight) &&
    lineHeight > 0
  )
    result.lineHeight = lineHeight;

  const weight = parseFontWeight(data['terminal.integrated.fontWeight']);
  if (weight) result.fontWeight = weight;
  const boldWeight = parseFontWeight(
    data['terminal.integrated.fontWeightBold'],
  );

  if (boldWeight) result.fontWeightBold = boldWeight;

  const ligs =
    data['terminal.integrated.fontLigatures.enabled'] ??
    data['terminal.integrated.fontLigatures'];

  if (typeof ligs === 'boolean') result.ligatures = ligs;

  if (typeof data['terminal.integrated.cursorBlinking'] === 'boolean')
    result.cursorBlink = data['terminal.integrated.cursorBlinking'];

  if (typeof data['terminal.integrated.macOptionIsMeta'] === 'boolean')
    result.macOptionIsMeta = data['terminal.integrated.macOptionIsMeta'];

  if (typeof data['terminal.integrated.copyOnSelection'] === 'boolean')
    result.copyOnSelect = data['terminal.integrated.copyOnSelection'];

  const scrollback = data['terminal.integrated.scrollback'];
  if (
    typeof scrollback === 'number' &&
    Number.isFinite(scrollback) &&
    scrollback > 0
  )
    result.scrollback = Math.round(scrollback);

  const contrast = data['terminal.integrated.minimumContrastRatio'];
  if (typeof contrast === 'number' && contrast >= 1 && contrast <= 21)
    result.minimumContrastRatio = contrast;

  const boldBright = data['terminal.integrated.drawBoldTextInBrightColors'];
  if (typeof boldBright === 'boolean')
    result.drawBoldTextInBrightColors = boldBright;

  const customColors = record(data['workbench.colorCustomizations']);

  for (const [vsKey, targetKey] of Object.entries(VSCODE_COLOR_MAP)) {
    color(result, targetKey, customColors[vsKey]);
  }

  const keybindingsFile = await readConfigFile(
    join(dirname(settingsPath), 'keybindings.json'),
  );

  if (keybindingsFile) {
    const vsKeys = parseVsCodeKeybinds(keybindingsFile.text, origin);
    if (vsKeys.length > 0) result.keyBindings = vsKeys;
  }

  // Only expose VS Code / Cursor when the user actually customized terminal settings.
  if (!isCustomized(result)) return null;

  return {
    appearance: result,
    mtimeMs: Math.max(file.mtimeMs, keybindingsFile?.mtimeMs ?? 0),
    customized: true,
  };
}

export async function readZedTerminal(
  configDir: string,
): Promise<DetectedProfile | null> {
  const file = await readConfigFile(join(configDir, 'zed/settings.json'));
  if (!file) return null;

  let data: Record<string, unknown>;

  try {
    data = record(parseJsonc(file.text));
  } catch {
    return null;
  }

  const term = record(data.terminal);

  const result = profile(
    term.font_family ?? data.buffer_font_family,
    term.font_size ?? data.buffer_font_size,
    term.cursor_shape,
  );

  const weight = parseFontWeight(term.font_weight);
  if (weight) result.fontWeight = weight;

  if (typeof term.line_height === 'string') {
    if (term.line_height === 'standard') result.lineHeight = 1.3;
    else if (term.line_height === 'comfortable') result.lineHeight = 1.6;
  } else if (
    term.line_height &&
    typeof term.line_height === 'object' &&
    typeof record(term.line_height).custom === 'number'
  ) {
    result.lineHeight = Number(record(term.line_height).custom);
  }

  if (term.blinking === 'off') result.cursorBlink = false;
  else if (term.blinking === 'on' || term.blinking === 'terminal_controlled')
    result.cursorBlink = true;

  if (typeof term.option_as_meta === 'boolean')
    result.macOptionIsMeta = term.option_as_meta;
  if (typeof term.copy_on_select === 'boolean')
    result.copyOnSelect = term.copy_on_select;
  if (
    typeof term.max_scroll_history_lines === 'number' &&
    term.max_scroll_history_lines > 0
  )
    result.scrollback = Math.round(term.max_scroll_history_lines);

  const keymapFile = await readConfigFile(join(configDir, 'zed/keymap.json'));

  if (keymapFile) {
    const zedKeys = parseZedKeybinds(keymapFile.text);
    if (zedKeys.length > 0) result.keyBindings = zedKeys;
  }

  if (!isCustomized(result)) return null;

  return {
    appearance: result,
    mtimeMs: Math.max(file.mtimeMs, keymapFile?.mtimeMs ?? 0),
    customized: true,
  };
}

function parseWarpYamlTheme(text: string): Record<string, string> {
  const colors: Record<string, string> = {};
  let section: '' | 'normal' | 'bright' = '';

  for (const rawLine of text.split('\n')) {
    if (/^\s*#/.test(rawLine)) continue;
    const indent = rawLine.search(/\S/);
    if (indent < 0) continue;
    const trimmed = rawLine.trim();

    if (indent <= 2 && /^normal:\s*$/.test(trimmed)) {
      section = 'normal';
      continue;
    }

    if (indent <= 2 && /^bright:\s*$/.test(trimmed)) {
      section = 'bright';
      continue;
    }

    if (indent === 0) section = '';

    const kv = /^([a-z_]+):\s*["']?(#[0-9a-f]{6})["']?/i.exec(trimmed);
    if (!kv?.[1] || !kv[2]) continue;
    const [, key, hex] = kv;

    if (section === 'normal' || section === 'bright') {
      const idx = ANSI.slice(0, 8).indexOf(key as (typeof ANSI)[number]);

      if (idx >= 0) {
        const target = ANSI[section === 'bright' ? idx + 8 : idx];
        if (target) setColor(colors, target, hex);
      }
    } else if (key === 'background' || key === 'foreground') {
      setColor(colors, key, hex);
    } else if (key === 'accent') {
      setColor(colors, 'cursor', hex);
    }
  }

  return colors;
}

export async function readWarpTerminal(
  home: string,
  configDir: string,
): Promise<DetectedProfile | null> {
  const file = await firstConfigFile(
    join(configDir, 'warp-terminal/user_preferences.json'),
    join(home, '.warp/user_preferences.json'),
  );

  if (!file) return null;

  let prefs: Record<string, unknown>;

  try {
    const root = record(JSON.parse(file.text));
    prefs = record(root.prefs ?? root);
  } catch {
    return null;
  }

  const unwrap = (key: string): unknown => {
    const raw = prefs[key];
    if (typeof raw !== 'string') return raw;

    try {
      return JSON.parse(raw);
    } catch {
      return raw;
    }
  };

  const result = profile(
    unwrap('FontName'),
    Number(unwrap('FontSize')),
    unwrap('InputCursorType'),
  );

  const lineHeight = Number(unwrap('LineHeightRatio'));
  if (Number.isFinite(lineHeight) && lineHeight > 0)
    result.lineHeight = lineHeight;

  const weight = parseFontWeight(unwrap('FontWeight'));
  if (weight) result.fontWeight = weight;

  const ligs = unwrap('LigaturesEnabled');
  if (typeof ligs === 'boolean') result.ligatures = ligs;

  const copy = unwrap('CopyOnSelect');
  if (typeof copy === 'boolean') result.copyOnSelect = copy;

  const themeRaw = unwrap('Theme');
  let themeName: unknown;

  if (typeof themeRaw === 'string') {
    themeName = themeRaw;
  } else if (typeof record(themeRaw).Custom === 'object') {
    themeName = record(record(themeRaw).Custom).name;
  }

  if (typeof themeName === 'string' && themeName.trim()) {
    const builtIn = namedTheme(themeName);
    if (builtIn) result.colors = {...builtIn};

    const yaml = await readLocalTheme(join(home, '.warp'), `${themeName}.yaml`);
    const parsed = yaml ? parseWarpYamlTheme(yaml) : {};
    if (Object.keys(parsed).length)
      result.colors = {...result.colors, ...parsed};
  }

  return {
    appearance: result,
    mtimeMs: file.mtimeMs,
    customized: isCustomized(result),
  };
}
