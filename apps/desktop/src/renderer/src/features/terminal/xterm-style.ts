import type {ITerminalOptions, ITheme} from '@xterm/xterm';

import {
  completePalette,
  presetColors,
  type TerminalTheme,
} from '../../../../shared/terminal-themes';
import {
  reducedMotion,
  screenReaderEnabled,
  increasedContrast,
} from '../../lib/accessibility';
import {cssColor, terminalFont} from '../../lib/code-style';
import {
  getExplicitTerminalSettings,
  getTerminalSettings,
  resolveTerminalFontFamily,
} from '../../lib/terminal-settings';
import {getColorMode} from '../../lib/theme';

/** Use the Loop theme for command output and tabs without a terminal palette. */
function codeTerminalTheme(): ITheme {
  const background = cssColor('--color-code-bg');
  const ink = cssColor('--color-body-strong');

  return {
    background,
    foreground: ink,
    cursor: ink,
    cursorAccent: background,
    selectionBackground: cssColor('--color-selection'),
    black: cssColor('--ansi-black'),
    red: cssColor('--color-diff-delete-ink'),
    green: cssColor('--color-diff-insert-ink'),
    yellow: cssColor('--ansi-yellow'),
    blue: cssColor('--ansi-blue'),
    magenta: cssColor('--ansi-magenta'),
    cyan: cssColor('--ansi-cyan'),
    white: cssColor('--ansi-white'),
    brightBlack: cssColor('--ansi-bright-black'),
    brightRed: cssColor('--ansi-bright-red'),
    brightGreen: cssColor('--ansi-bright-green'),
    brightYellow: cssColor('--ansi-bright-yellow'),
    brightBlue: cssColor('--ansi-bright-blue'),
    brightMagenta: cssColor('--ansi-bright-magenta'),
    brightCyan: cssColor('--ansi-bright-cyan'),
    brightWhite: cssColor('--ansi-bright-white'),
  };
}

function platformFallbackFonts(): string {
  const hint =
    typeof navigator !== 'undefined'
      ? `${navigator.platform} ${navigator.userAgent}`.toLowerCase()
      : '';

  if (hint.includes('win')) {
    return '"Cascadia Mono", Consolas, "Courier New", ui-monospace, monospace';
  }

  if (hint.includes('mac')) {
    return '"SF Mono", Menlo, Monaco, ui-monospace, monospace';
  }

  return '"DejaVu Sans Mono", "Liberation Mono", "Ubuntu Mono", ui-monospace, monospace';
}

type TerminalLook = Required<
  Pick<
    ITerminalOptions,
    | 'allowProposedApi'
    | 'fontFamily'
    | 'fontSize'
    | 'fontWeight'
    | 'lineHeight'
    | 'minimumContrastRatio'
    | 'theme'
  >
>;

/**
 * Command output in chat follows Loop's code theme and only honors explicit user font/size
 * overrides — never imported external terminal defaults, so opening a Terminal tab won't cause
 * chat command blocks to jump.
 */
export function terminalLook(): TerminalLook {
  const theme = terminalFont();
  const explicit = getExplicitTerminalSettings();

  return {
    allowProposedApi: true,
    fontFamily: resolveTerminalFontFamily(
      explicit.fontFamily ?? '',
      theme.family,
    ),
    fontSize: explicit.fontSize ?? theme.size,
    fontWeight: 'normal',
    lineHeight: explicit.lineHeight ?? theme.lineHeight / theme.size,
    minimumContrastRatio: 4.5,
    theme: codeTerminalTheme(),
  };
}

function loopTabLook(): TerminalLook {
  const user = getTerminalSettings();
  const hasDom = typeof document !== 'undefined' && Boolean(document.body);

  if (!hasDom) {
    return {
      allowProposedApi: true,
      fontFamily: resolveTerminalFontFamily(
        user.fontFamily,
        platformFallbackFonts(),
      ),
      fontSize: user.fontSize ?? 13,
      fontWeight: 'normal',
      lineHeight: user.lineHeight ?? 1.2,
      minimumContrastRatio: 1,
      theme: completePalette({}, getColorMode()),
    };
  }

  const font = terminalFont();

  return {
    allowProposedApi: true,
    fontFamily: resolveTerminalFontFamily(user.fontFamily, font.family),
    fontSize: user.fontSize ?? font.size,
    fontWeight: 'normal',
    lineHeight: user.lineHeight ?? font.lineHeight / font.size,
    minimumContrastRatio: 1,
    theme: codeTerminalTheme(),
  };
}

function resolveTabLook(
  name: TerminalTheme,
  mode: 'dark' | 'light',
): TerminalLook {
  if (name === 'loop') return loopTabLook();

  const user = getTerminalSettings();
  const syncedColors =
    mode === 'light' && user.lightColors ? user.lightColors : user.colors;

  const palette = presetColors(name, syncedColors, mode);

  // When `theme === 'auto'` and no synced palette is available, follow Loop's light/dark theme
  // instead of hardcoding any third-party terminal palette.
  if (!palette) return loopTabLook();

  return {
    allowProposedApi: true,
    fontFamily: resolveTerminalFontFamily(
      user.fontFamily,
      platformFallbackFonts(),
    ),
    fontSize: user.fontSize ?? 13,
    fontWeight: 'normal',
    lineHeight: user.lineHeight ?? 1.2,
    minimumContrastRatio: 1,
    theme: palette,
  };
}

type TerminalOptions = TerminalLook &
  Required<
    Pick<
      ITerminalOptions,
      | 'fontWeightBold'
      | 'drawBoldTextInBrightColors'
      | 'scrollSensitivity'
      | 'fastScrollSensitivity'
      | 'cursorStyle'
      | 'cursorBlink'
      | 'screenReaderMode'
      | 'macOptionClickForcesSelection'
      | 'macOptionIsMeta'
      | 'scrollOnUserInput'
      | 'scrollback'
    >
  >;

export function terminalOptions(): TerminalOptions {
  const user = getTerminalSettings();
  const mode = getColorMode();

  const name =
    user.lightTheme && mode === 'light' ? user.lightTheme : user.theme;

  const look = resolveTabLook(name, mode);

  return {
    ...look,
    fontWeight: user.fontWeight ?? look.fontWeight,
    fontWeightBold: user.fontWeightBold,
    drawBoldTextInBrightColors: user.drawBoldTextInBrightColors,
    minimumContrastRatio: Math.max(
      increasedContrast() ? 7 : 1,
      user.minimumContrastRatio ?? look.minimumContrastRatio,
    ),
    cursorStyle: user.cursorStyle,
    screenReaderMode: screenReaderEnabled(),
    cursorBlink: user.cursorBlink && !reducedMotion(),
    macOptionClickForcesSelection: true,
    macOptionIsMeta: user.macOptionIsMeta,
    scrollSensitivity: user.scrollSensitivity,
    fastScrollSensitivity: user.fastScrollSensitivity,
    scrollOnUserInput: user.scrollOnUserInput,
    scrollback: user.scrollback,
  };
}
