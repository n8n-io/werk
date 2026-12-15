import type {ITerminalOptions, ITheme} from '@xterm/xterm';

import {
  presetColors,
  isLightTerminal,
  type TerminalTheme,
} from '../../../../shared/terminal-themes';
import {cssColor, terminalFont} from '../../lib/code-style';
import {
  getTerminalSettings,
  resolveTerminalFontFamily,
} from '../../lib/terminal-settings';
import {getColorMode} from '../../lib/theme';

/**
 * The code surface's colours, so the terminal reads like the app's other code views. Opaque on purpose: xterm's
 * stylesheet paints black behind a transparent theme. Red and green are the diff inks, so `git diff` here matches
 * the Changes page; each mode supplies a readable ANSI palette.
 */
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

/** Command output in chat follows the code theme. Terminal tabs can use it too. */
export function terminalLook(): TerminalLook {
  const theme = terminalFont();
  const user = getTerminalSettings();

  return {
    allowProposedApi: true,
    fontFamily: resolveTerminalFontFamily(user.fontFamily, theme.family),
    fontSize: user.fontSize ?? theme.size,
    fontWeight: 'normal',
    lineHeight: user.lineHeight ?? theme.lineHeight / theme.size,
    minimumContrastRatio: 4.5,
    theme: codeTerminalTheme(),
  };
}

const TERMINAL_FONTS =
  '"SF Mono", Menlo, Monaco, "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Liberation Mono", "Symbols Nerd Font Mono", "MesloLGS Nerd Font", "JetBrainsMono Nerd Font", "Hack Nerd Font", monospace';

function terminalPreset(name: Exclude<TerminalTheme, 'loop'>): TerminalLook {
  const user = getTerminalSettings();
  const theme = presetColors(name, user.colors);

  return {
    allowProposedApi: true,
    fontFamily: resolveTerminalFontFamily(user.fontFamily, TERMINAL_FONTS),
    fontSize: user.fontSize ?? 14,
    fontWeight: 500,
    lineHeight: user.lineHeight ?? 1,
    minimumContrastRatio: isLightTerminal(theme.background) ? 4.5 : 3,
    theme,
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

  const name =
    user.lightTheme && getColorMode() === 'light'
      ? user.lightTheme
      : user.theme;

  const look = name === 'loop' ? terminalLook() : terminalPreset(name);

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
