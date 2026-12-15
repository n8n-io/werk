import type {ITerminalOptions, ITheme} from '@xterm/xterm';

import {
  completePalette,
  presetColors,
  type TerminalTheme,
} from '../../../../shared/terminal-themes';
import {cssColor, terminalFont} from '../../lib/code-style';
import {
  getExplicitTerminalSettings,
  getTerminalSettings,
  resolveTerminalFontFamily,
} from '../../lib/terminal-settings';
import {getColorMode} from '../../lib/theme';

/**
 * The code surface's colours, so the terminal reads like the app's other code views. Opaque on purpose: xterm's
 * minimumContrastRatio math skips alpha backgrounds, and the terminal sits on the same solid card either way.
 */
function codeTerminalTheme(): ITheme {
  return {
    background: cssColor('--code-bg'),
    foreground: cssColor('--ink'),
    cursor: cssColor('--ink'),
    cursorAccent: cssColor('--code-bg'),
    selectionBackground: cssColor('--selected'),
    black: cssColor('--terminal-black'),
    red: cssColor('--terminal-red'),
    green: cssColor('--terminal-green'),
    yellow: cssColor('--terminal-yellow'),
    blue: cssColor('--terminal-blue'),
    magenta: cssColor('--terminal-magenta'),
    cyan: cssColor('--terminal-cyan'),
    white: cssColor('--terminal-white'),
    brightBlack: cssColor('--terminal-bright-black'),
    brightRed: cssColor('--terminal-bright-red'),
    brightGreen: cssColor('--terminal-bright-green'),
    brightYellow: cssColor('--terminal-bright-yellow'),
    brightBlue: cssColor('--terminal-bright-blue'),
    brightMagenta: cssColor('--terminal-bright-magenta'),
    brightCyan: cssColor('--terminal-bright-cyan'),
    brightWhite: cssColor('--terminal-bright-white'),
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
    minimumContrastRatio:
      user.minimumContrastRatio ?? look.minimumContrastRatio,
    cursorStyle: user.cursorStyle,
    cursorBlink: user.cursorBlink,
    macOptionClickForcesSelection: true,
    macOptionIsMeta: user.macOptionIsMeta,
    scrollSensitivity: user.scrollSensitivity,
    fastScrollSensitivity: user.fastScrollSensitivity,
    scrollOnUserInput: user.scrollOnUserInput,
    scrollback: user.scrollback,
  };
}
