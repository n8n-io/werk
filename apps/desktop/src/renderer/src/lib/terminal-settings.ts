import type {TerminalAppearance} from '@n8n-loop/protocol/host-api/types';
import {useSyncExternalStore} from 'react';

import {
  GHOSTTY_DARK,
  isTerminalTheme,
  type TerminalTheme,
} from '../../../shared/terminal-themes';

export type TerminalCursorStyle = 'bar' | 'block' | 'underline';

function normalizeColors(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== 'object') return null;
  const colors: Record<string, string> = {};

  for (const [name, value] of Object.entries(raw)) {
    if (
      Object.hasOwn(GHOSTTY_DARK, name) &&
      typeof value === 'string' &&
      /^#[0-9a-f]{6}$/i.test(value)
    )
      colors[name] = value;
  }

  return Object.keys(colors).length ? colors : null;
}

/** Device-local appearance and behavior settings for embedded xterm terminals. */
export interface TerminalSettings {
  theme: TerminalTheme;
  lightTheme: TerminalTheme | null;
  colors: Record<string, string> | null;
  /** Custom font family (e.g. a Nerd Font); empty string follows the active theme. */
  fontFamily: string;
  /** Font size in px; null follows the active theme. */
  fontSize: number | null;
  /** Line height multiplier (e.g. 1.5); null follows the active theme. */
  lineHeight: number | null;
  /** Enable OpenType coding ligatures (e.g. =>, !==) when the chosen font supports them. */
  ligatures: boolean;
  fontWeight: number | null;
  fontWeightBold: number;
  paddingX: number;
  paddingY: number;
  minimumContrastRatio: number | null;
  drawBoldTextInBrightColors: boolean;
  gpuAcceleration: boolean;
  inlineImages: boolean;
  copyOnSelect: boolean;
  trimGutter: boolean;
  rightClickPaste: boolean;
  allowOsc52: boolean;
  hidePointer: boolean;
  scrollOnUserInput: boolean;
  scrollSensitivity: number;
  fastScrollSensitivity: number;
  cursorStyle: TerminalCursorStyle;
  cursorBlink: boolean;
  macOptionIsMeta: boolean;
  scrollback: number;
}

const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = {
  theme: 'auto',
  lightTheme: null,
  colors: null,
  fontFamily: '',
  fontSize: null,
  lineHeight: null,
  ligatures: true,
  fontWeight: null,
  fontWeightBold: 700,
  paddingX: 16,
  paddingY: 12,
  minimumContrastRatio: null,
  drawBoldTextInBrightColors: true,
  gpuAcceleration: true,
  inlineImages: true,
  copyOnSelect: false,
  trimGutter: true,
  rightClickPaste: false,
  allowOsc52: true,
  hidePointer: false,
  scrollOnUserInput: true,
  scrollSensitivity: 1.15,
  fastScrollSensitivity: 5,
  cursorStyle: 'block',
  cursorBlink: true,
  macOptionIsMeta: true,
  scrollback: 10_000,
};

const STORAGE_KEY = 'rokura:terminal-settings';
const listeners = new Set<() => void>();

/** Bundled Nerd Font Symbols Only fallback (PUA-scoped) so prompt icons render without installing a Nerd Font. */
export const NERD_FONT_FALLBACK = '"Symbols Nerd Font Mono"';

export function isTerminalCursorStyle(
  value: unknown,
): value is TerminalCursorStyle {
  return value === 'bar' || value === 'block' || value === 'underline';
}

/** Inserts the bundled Nerd Font symbols fallback right before any generic `monospace` family. */
function appendNerdFontFallback(stack: string): string {
  const parts = stack
    .split(',')
    .map(p => p.trim())
    .filter(Boolean);

  if (
    parts.some(
      p =>
        p.replace(/^['"]|['"]$/g, '').toLowerCase() ===
        'symbols nerd font mono',
    )
  ) {
    return parts.join(', ');
  }

  const monoIdx = parts.findIndex(p => p.toLowerCase() === 'monospace');

  if (monoIdx === -1) {
    return [...parts, NERD_FONT_FALLBACK].join(', ');
  }

  return [
    ...parts.slice(0, monoIdx),
    NERD_FONT_FALLBACK,
    ...parts.slice(monoIdx),
  ].join(', ');
}

/** Formats a user-selected font family with the theme's fallback stack and bundled Nerd Font symbols. */
export function resolveTerminalFontFamily(
  customFont: string,
  fallback: string,
): string {
  const trimmed = customFont.trim();
  if (!trimmed) return appendNerdFontFallback(fallback);

  const alreadyQuoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")));

  if (trimmed.includes(',') || alreadyQuoted) {
    return appendNerdFontFallback(`${trimmed}, ${fallback}`);
  }

  const escaped = trimmed.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

  return appendNerdFontFallback(`"${escaped}", ${fallback}`);
}

function numberInRange<T extends number | null>(
  value: unknown,
  min: number,
  max: number,
  fallback: T,
  precision = 1,
): number | T {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;

  return (
    Math.round(Math.min(max, Math.max(min, value)) * precision) / precision
  );
}

export function normalizeTerminalSettings(
  raw: Record<string, unknown>,
): TerminalSettings {
  const defaults = DEFAULT_TERMINAL_SETTINGS;
  const colors = normalizeColors(raw.colors);

  const flag = (key: keyof TerminalSettings) =>
    typeof raw[key] === 'boolean' ? raw[key] : defaults[key] === true;

  return {
    theme: isTerminalTheme(raw.theme) ? raw.theme : defaults.theme,
    lightTheme: isTerminalTheme(raw.lightTheme) ? raw.lightTheme : null,
    colors,
    fontFamily:
      typeof raw.fontFamily === 'string'
        ? raw.fontFamily.trim().slice(0, 300)
        : defaults.fontFamily,
    fontSize: numberInRange(raw.fontSize, 10, 24, null),
    lineHeight: numberInRange(raw.lineHeight, 1, 2.2, null, 100),
    fontWeight: numberInRange(raw.fontWeight, 100, 900, null),
    fontWeightBold: numberInRange(
      raw.fontWeightBold,
      100,
      900,
      defaults.fontWeightBold,
    ),
    paddingX: numberInRange(raw.paddingX, 0, 40, defaults.paddingX),
    paddingY: numberInRange(raw.paddingY, 0, 40, defaults.paddingY),
    minimumContrastRatio: numberInRange(
      raw.minimumContrastRatio,
      1,
      21,
      null,
      100,
    ),
    ligatures: flag('ligatures'),
    drawBoldTextInBrightColors: flag('drawBoldTextInBrightColors'),
    gpuAcceleration: flag('gpuAcceleration'),
    inlineImages: flag('inlineImages'),
    cursorStyle: isTerminalCursorStyle(raw.cursorStyle)
      ? raw.cursorStyle
      : defaults.cursorStyle,
    cursorBlink: flag('cursorBlink'),
    macOptionIsMeta: flag('macOptionIsMeta'),
    copyOnSelect: flag('copyOnSelect'),
    trimGutter: flag('trimGutter'),
    rightClickPaste: flag('rightClickPaste'),
    allowOsc52: flag('allowOsc52'),
    hidePointer: flag('hidePointer'),
    scrollOnUserInput: flag('scrollOnUserInput'),
    scrollSensitivity: numberInRange(
      raw.scrollSensitivity,
      0.1,
      10,
      defaults.scrollSensitivity,
      100,
    ),
    fastScrollSensitivity: numberInRange(
      raw.fastScrollSensitivity,
      1,
      20,
      defaults.fastScrollSensitivity,
      100,
    ),
    scrollback: numberInRange(
      raw.scrollback,
      500,
      100_000,
      defaults.scrollback,
    ),
  };
}

let automatic = DEFAULT_TERMINAL_SETTINGS;
let source: string | undefined;

export function terminalSource(): string | undefined {
  return source;
}

/** Keep the local appearance in memory. Only explicit changes belong in storage. */
export function applyTerminalDefaults(
  appearance: TerminalAppearance | null,
): void {
  source = appearance?.source;
  automatic = appearance
    ? normalizeTerminalSettings({...appearance})
    : DEFAULT_TERMINAL_SETTINGS;

  cachedRaw = undefined;
  for (const listener of listeners) listener();
}

function parse(raw: string | null): TerminalSettings {
  if (!raw) return automatic;

  try {
    const obj = JSON.parse(raw) as unknown;
    if (!obj || typeof obj !== 'object') return automatic;

    // Older versions saved all eight settings, including values the user left at their defaults.
    const legacy =
      'fontFamily' in obj &&
      'scrollback' in obj &&
      'macOptionIsMeta' in obj &&
      'cursorStyle' in obj &&
      'lineHeight' in obj &&
      'fontSize' in obj &&
      'cursorBlink' in obj &&
      'ligatures' in obj &&
      !('theme' in obj);

    const overrides = legacy
      ? changesFrom(
          normalizeTerminalSettings({...obj}),
          DEFAULT_TERMINAL_SETTINGS,
        )
      : obj;

    return normalizeTerminalSettings({
      ...automatic,
      ...overrides,
      colors: automatic.colors,
    });
  } catch {
    return automatic;
  }
}

function readRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

let cachedRaw: string | null | undefined;
let cached: TerminalSettings = DEFAULT_TERMINAL_SETTINGS;
let storageFailed = false;

export function getTerminalSettings(): TerminalSettings {
  if (storageFailed) return cached;
  const raw = readRaw();

  if (raw !== cachedRaw) {
    cachedRaw = raw;
    cached = parse(raw);
  }

  return cached;
}

function changesFrom(settings: TerminalSettings, defaults: TerminalSettings) {
  return Object.fromEntries(
    Object.entries(settings).filter(
      ([key, value]) =>
        key !== 'colors' && value !== defaults[key as keyof TerminalSettings],
    ),
  );
}

function commit(next: TerminalSettings): void {
  const normalized = normalizeTerminalSettings(
    next as unknown as Record<string, unknown>,
  );

  const serialized = JSON.stringify(changesFrom(normalized, automatic));
  cached = normalized;

  try {
    localStorage.setItem(STORAGE_KEY, serialized);
    cachedRaw = serialized;
    storageFailed = false;
  } catch {
    // Keep the choice for this session when storage is unavailable.
    storageFailed = true;
  }

  for (const listener of listeners) listener();
}

export function setTerminalSettings(patch: Partial<TerminalSettings>): void {
  commit({...getTerminalSettings(), ...patch});
}

export function resetTerminalSettings(): void {
  cached = automatic;

  try {
    localStorage.removeItem(STORAGE_KEY);
    cachedRaw = null;
    storageFailed = false;
  } catch {
    storageFailed = true;
  }

  for (const listener of listeners) listener();
}

export function isDefaultTerminalSettings(s: TerminalSettings): boolean {
  return Object.keys(changesFrom(s, automatic)).length === 0;
}

export function subscribeTerminalSettings(listener: () => void): () => void {
  listeners.add(listener);

  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || !event.key) {
      storageFailed = false;
      cachedRaw = undefined;
      listener();
    }
  };

  window.addEventListener('storage', onStorage);

  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useTerminalSettings(): TerminalSettings {
  return useSyncExternalStore(subscribeTerminalSettings, getTerminalSettings);
}
