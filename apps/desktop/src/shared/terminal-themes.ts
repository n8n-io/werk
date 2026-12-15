/**
 * Built-in terminal color palettes and color helpers.
 *
 * No single external terminal's palette is assumed as the universal default: when `theme === 'auto'`
 * has no detected colors, Loop falls back to its own light/dark code theme.
 */

export const ANSI = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const;

export interface TerminalPalette {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  selectionForeground: string;
  black: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  magenta: string;
  cyan: string;
  white: string;
  brightBlack: string;
  brightRed: string;
  brightGreen: string;
  brightYellow: string;
  brightBlue: string;
  brightMagenta: string;
  brightCyan: string;
  brightWhite: string;
}

export const PALETTE_KEYS = new Set<string>([
  'background',
  'foreground',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'selectionForeground',
  ...ANSI,
]);

type Row = [string, string, string, string, string, string, string, string];

/** Each row gives background/foreground/cursor/cursorAccent/selectionBackground/selectionForeground, then normal and bright ANSI colors. */
function palette(
  [
    background,
    foreground,
    cursor,
    cursorAccent,
    selectionBackground,
    selectionForeground,
  ]: [string, string, string, string, string, string],
  normal: Row,
  bright: Row,
): TerminalPalette {
  const colors = [...normal, ...bright];

  return {
    background,
    foreground,
    cursor,
    cursorAccent,
    selectionBackground,
    selectionForeground,
    ...(Object.fromEntries(ANSI.map((key, i) => [key, colors[i]])) as Record<
      (typeof ANSI)[number],
      string
    >),
  };
}

/** Ghostty's own built-in default dark palette (used when Ghostty is detected without a custom theme). */
export const GHOSTTY_DARK: TerminalPalette = palette(
  ['#282c34', '#ffffff', '#ffffff', '#282c34', '#4d5566', '#ffffff'],
  [
    '#1d1f21',
    '#cc6666',
    '#b5bd68',
    '#f0c674',
    '#81a2be',
    '#b294bb',
    '#8abeb7',
    '#c5c8c6',
  ],
  [
    '#666666',
    '#d54e53',
    '#b9ca4a',
    '#e7c547',
    '#7aa6da',
    '#c397d8',
    '#70c0b1',
    '#eaeaea',
  ],
);

/** macOS Terminal.app's built-in "Basic" light profile (omitted by Apple from com.apple.Terminal.plist when untouched). */
export const APPLE_TERMINAL_BASIC: TerminalPalette = palette(
  ['#ffffff', '#000000', '#929292', '#ffffff', '#a4c9ff', '#000000'],
  [
    '#000000',
    '#990000',
    '#00a600',
    '#999900',
    '#0000b2',
    '#b200b2',
    '#00a6b2',
    '#bfbfbf',
  ],
  [
    '#666666',
    '#e50000',
    '#00d900',
    '#e5e500',
    '#0000ff',
    '#e500e5',
    '#00e5e5',
    '#e5e5e5',
  ],
);

const TANGO_LIGHT: TerminalPalette = palette(
  ['#ffffff', '#2e3434', '#2e3434', '#ffffff', '#accef7', '#2e3434'],
  [
    '#2e3436',
    '#cc0000',
    '#4e9a06',
    '#8e7700',
    '#3465a4',
    '#75507b',
    '#05727e',
    '#6a6a6a',
  ],
  [
    '#555753',
    '#ef2929',
    '#1b7a1b',
    '#6d5a00',
    '#204a87',
    '#ad7fa8',
    '#034b50',
    '#3d3d3d',
  ],
);

const TANGO_DARK: TerminalPalette = palette(
  ['#1e1e1e', '#d3d7cf', '#ffffff', '#1e1e1e', '#455a64', '#ffffff'],
  [
    '#2e3436',
    '#cc0000',
    '#4e9a06',
    '#c4a000',
    '#3465a4',
    '#75507b',
    '#06989a',
    '#d3d7cf',
  ],
  [
    '#555753',
    '#ef2929',
    '#8ae234',
    '#fce94f',
    '#729fcf',
    '#ad7fa8',
    '#34e2e2',
    '#eeeeec',
  ],
);

// prettier-ignore
export const TERMINAL_THEMES: Record<string, TerminalPalette> = {
  'Atom One Dark': palette(
    ['#21252b', '#abb2bf', '#abb2bf', '#21252b', '#323844', '#abb2bf'],
    ['#21252b', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf'],
    ['#767676', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#abb2bf'],
  ),
  'Atom One Light': palette(
    ['#f9f9f9', '#2a2c33', '#bbbbbb', '#ffffff', '#ededed', '#2a2c33'],
    ['#000000', '#de3e35', '#3f953a', '#d2b67c', '#2f5af3', '#950095', '#3f953a', '#bbbbbb'],
    ['#000000', '#de3e35', '#3f953a', '#d2b67c', '#2f5af3', '#a00095', '#3f953a', '#ffffff'],
  ),
  'Ayu Dark': palette(
    ['#0b0e14', '#bfbdb6', '#e6b450', '#0b0e14', '#273747', '#bfbdb6'],
    ['#1e232b', '#ea6c73', '#7fd962', '#f9af4f', '#53bdfa', '#cda1fa', '#90e1c6', '#c7c7c7'],
    ['#686868', '#f07178', '#aad94c', '#ffb454', '#59c2ff', '#d2a6ff', '#95e6cb', '#ffffff'],
  ),
  'Ayu Light': palette(
    ['#fafafa', '#5c6166', '#ff9940', '#fafafa', '#d1e4f4', '#5c6166'],
    ['#000000', '#f07171', '#86b300', '#f2ae49', '#399ee6', '#a37acc', '#4cbf99', '#828c99'],
    ['#5c6166', '#f07171', '#86b300', '#f2ae49', '#399ee6', '#a37acc', '#4cbf99', '#abb0b6'],
  ),
  Campbell: palette(
    ['#0c0c0c', '#cccccc', '#ffffff', '#0c0c0c', '#ffffff', '#0c0c0c'],
    ['#0c0c0c', '#c50f1f', '#13a10e', '#c19c00', '#0037da', '#881798', '#3a96dd', '#cccccc'],
    ['#767676', '#e74856', '#16c60c', '#f9f1a5', '#3b78ff', '#b4009e', '#61d6d6', '#f2f2f2'],
  ),
  'Catppuccin Latte': palette(
    ['#eff1f5', '#4c4f69', '#dc8a78', '#eff1f5', '#acb0be', '#4c4f69'],
    ['#5c5f77', '#d20f39', '#40a02b', '#df8e1d', '#1e66f5', '#ea76cb', '#179299', '#acb0be'],
    ['#6c6f85', '#de293e', '#49af3d', '#eea02d', '#456eff', '#fe85d8', '#2d9fa8', '#bcc0cc'],
  ),
  'Catppuccin Mocha': palette(
    ['#1e1e2e', '#cdd6f4', '#f5e0dc', '#1e1e2e', '#585b70', '#cdd6f4'],
    ['#45475a', '#f38ba8', '#a6e3a1', '#f9e2af', '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8'],
    ['#585b70', '#f37799', '#89d88b', '#ebd391', '#74a8fc', '#f2aede', '#6bd7ca', '#bac2de'],
  ),
  Dracula: palette(
    ['#282a36', '#f8f8f2', '#f8f8f2', '#282a36', '#44475a', '#ffffff'],
    ['#21222c', '#ff5555', '#50fa7b', '#f1fa8c', '#bd93f9', '#ff79c6', '#8be9fd', '#f8f8f2'],
    ['#6272a4', '#ff6e6e', '#69ff94', '#ffffa5', '#d6acff', '#ff92df', '#a4ffff', '#ffffff'],
  ),
  'Everforest Dark': palette(
    ['#2d353b', '#d3c6aa', '#d3c6aa', '#2d353b', '#475258', '#d3c6aa'],
    ['#475258', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#d3c6aa'],
    ['#475258', '#e67e80', '#a7c080', '#dbbc7f', '#7fbbb3', '#d699b6', '#83c092', '#d3c6aa'],
  ),
  'Everforest Light': palette(
    ['#fdf6e3', '#5c6a72', '#5c6a72', '#fdf6e3', '#e0dcc7', '#5c6a72'],
    ['#5c6a72', '#f85552', '#8da101', '#dfa000', '#3a94c5', '#df69ba', '#35a77c', '#dfddc8'],
    ['#5c6a72', '#f85552', '#8da101', '#dfa000', '#3a94c5', '#df69ba', '#35a77c', '#dfddc8'],
  ),
  ghostty: GHOSTTY_DARK,
  'GitHub Dark Default': palette(
    ['#0d1117', '#e6edf3', '#2f81f7', '#6fc1ff', '#264f78', '#e6edf3'],
    ['#484f58', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4'],
    ['#6e7681', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#ffffff'],
  ),
  'GitHub Light Default': palette(
    ['#ffffff', '#1f2328', '#0969da', '#ffffff', '#b6e3ff', '#1f2328'],
    ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781'],
    ['#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f'],
  ),
  'Gruvbox Dark': palette(
    ['#282828', '#ebdbb2', '#ebdbb2', '#282828', '#665c54', '#ebdbb2'],
    ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984'],
    ['#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2'],
  ),
  'Gruvbox Light': palette(
    ['#fbf1c7', '#3c3836', '#3c3836', '#fbf1c7', '#d5c4a1', '#3c3836'],
    ['#fbf1c7', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#7c6f64'],
    ['#928374', '#9d0006', '#79740e', '#b57614', '#076678', '#8f3f71', '#427b58', '#3c3836'],
  ),
  Kanagawa: palette(
    ['#1f1f28', '#dcd7ba', '#c8c093', '#1f1f28', '#2d4f67', '#dcd7ba'],
    ['#090618', '#c34043', '#76946a', '#c0a36e', '#7e9cd8', '#957fb8', '#6a9589', '#c8c093'],
    ['#727169', '#e82424', '#98bb6c', '#e6c384', '#7fb4ca', '#938aa9', '#7aa89f', '#dcd7ba'],
  ),
  'Monokai Classic': palette(
    ['#272822', '#fdfff1', '#c0c1b5', '#8d8e82', '#57584f', '#fdfff1'],
    ['#272822', '#f92672', '#a6e22e', '#e6db74', '#fd971f', '#ae81ff', '#66d9ef', '#fdfff1'],
    ['#6e7066', '#f92672', '#a6e22e', '#e6db74', '#fd971f', '#ae81ff', '#66d9ef', '#fdfff1'],
  ),
  Nord: palette(
    ['#2e3440', '#d8dee9', '#eceff4', '#2e3440', '#4c566a', '#eceff4'],
    ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0'],
    ['#596377', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'],
  ),
  'Nord Light': palette(
    ['#e5e9f0', '#414858', '#7bb3c3', '#3b4252', '#d8dee9', '#4c556a'],
    ['#3b4252', '#bf616a', '#96b17f', '#c5a565', '#81a1c1', '#b48ead', '#7bb3c3', '#a5abb6'],
    ['#4c566a', '#bf616a', '#96b17f', '#c5a565', '#81a1c1', '#b48ead', '#82afae', '#eceff4'],
  ),
  'One Half Dark': palette(
    ['#282c34', '#dcdfe4', '#a3b3cc', '#282c34', '#474e5d', '#dcdfe4'],
    ['#282c34', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4'],
    ['#5a6374', '#e06c75', '#98c379', '#e5c07b', '#61afef', '#c678dd', '#56b6c2', '#dcdfe4'],
  ),
  'One Half Light': palette(
    ['#fafafa', '#383a42', '#4f525e', '#fafafa', '#bfceff', '#383a42'],
    ['#383a42', '#e45649', '#50a14f', '#c18301', '#0184bc', '#a626a4', '#0997b3', '#fafafa'],
    ['#4f525e', '#df6c75', '#98c379', '#e4c07a', '#61afef', '#c577dd', '#56b5c1', '#ffffff'],
  ),
  'Rose Pine': palette(
    ['#191724', '#e0def4', '#524f67', '#e0def4', '#403d52', '#e0def4'],
    ['#26233a', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4'],
    ['#6e6a86', '#eb6f92', '#31748f', '#f6c177', '#9ccfd8', '#c4a7e7', '#ebbcba', '#e0def4'],
  ),
  'Rose Pine Dawn': palette(
    ['#faf4ed', '#575279', '#cecacd', '#575279', '#dfdad9', '#575279'],
    ['#f2e9e1', '#b4637a', '#286983', '#ea9d34', '#56949f', '#907aa9', '#d7827e', '#575279'],
    ['#9893a5', '#b4637a', '#286983', '#ea9d34', '#56949f', '#907aa9', '#d7827e', '#575279'],
  ),
  'Solarized Dark': palette(
    ['#002b36', '#839496', '#839496', '#002b36', '#073642', '#93a1a1'],
    ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5'],
    ['#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
  ),
  'Solarized Light': palette(
    ['#fdf6e3', '#657b83', '#657b83', '#fdf6e3', '#eee8d5', '#586e75'],
    ['#073642', '#dc322f', '#859900', '#b58900', '#268bd2', '#d33682', '#2aa198', '#eee8d5'],
    ['#002b36', '#cb4b16', '#586e75', '#657b83', '#839496', '#6c71c4', '#93a1a1', '#fdf6e3'],
  ),
  'Tango Dark': TANGO_DARK,
  tango: TANGO_LIGHT,
  TokyoNight: palette(
    ['#1a1b26', '#c0caf5', '#c0caf5', '#15161e', '#33467c', '#c0caf5'],
    ['#15161e', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6'],
    ['#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
  ),
  'TokyoNight Day': palette(
    ['#e1e2e7', '#3760bf', '#3760bf', '#e1e2e7', '#99a7df', '#3760bf'],
    ['#e9e9ed', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#6172b0'],
    ['#a1a6c5', '#f52a65', '#587539', '#8c6c3e', '#2e7de9', '#9854f1', '#007197', '#3760bf'],
  ),
  'TokyoNight Storm': palette(
    ['#24283b', '#c0caf5', '#c0caf5', '#1d202f', '#364a82', '#c0caf5'],
    ['#1d202f', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6'],
    ['#414868', '#f7768e', '#9ece6a', '#e0af68', '#7aa2f7', '#bb9af7', '#7dcfff', '#c0caf5'],
  ),
  'Tomorrow Night': palette(
    ['#1d1f21', '#c5c8c6', '#c5c8c6', '#1d1f21', '#373b41', '#c5c8c6'],
    ['#1d1f21', '#cc6666', '#b5bd68', '#f0c674', '#81a2be', '#b294bb', '#8abeb7', '#c5c8c6'],
    ['#666666', '#d54e53', '#b9ca4a', '#e7c547', '#7aa6da', '#c397d8', '#70c0b1', '#eaeaea'],
  ),
};

export type TerminalTheme = keyof typeof TERMINAL_THEMES | 'loop' | 'auto';

export function isTerminalTheme(value: unknown): value is TerminalTheme {
  return (
    value === 'loop' ||
    value === 'auto' ||
    (typeof value === 'string' && Object.hasOwn(TERMINAL_THEMES, value))
  );
}

export function isLightTerminal(background: string): boolean {
  const rgb = Number.parseInt(background.slice(1), 16);

  return (
    0.299 * (rgb >> 16) + 0.587 * ((rgb >> 8) & 255) + 0.114 * (rgb & 255) >=
    128
  );
}

/**
 * Complete a partial color map into a full xterm palette, choosing a neutral dark or light base
 * matching the background luminance (or the requested mode when no background is provided).
 */
export function completePalette(
  colors: Record<string, string>,
  fallbackMode: 'dark' | 'light' = 'dark',
): TerminalPalette {
  const light = colors.background
    ? isLightTerminal(colors.background)
    : fallbackMode === 'light';

  const base = light ? TANGO_LIGHT : TANGO_DARK;
  const theme: TerminalPalette = {...base, ...colors};
  theme.cursor = colors.cursor ?? theme.foreground;
  theme.cursorAccent = colors.cursorAccent ?? theme.background;

  return theme;
}

/**
 * Resolve a non-'loop' theme name to a full palette.
 * Returns `null` for `'auto'` when the synced terminal provides no colors (caller falls back to Loop's theme).
 */
export function presetColors(
  name: Exclude<TerminalTheme, 'loop'>,
  colors: Record<string, string> | null,
  fallbackMode: 'dark' | 'light' = 'dark',
): TerminalPalette | null {
  if (name !== 'auto') return TERMINAL_THEMES[name] ?? null;
  if (!colors || Object.keys(colors).length === 0) return null;

  return completePalette(colors, fallbackMode);
}

const THEME_ALIASES: Record<string, string> = {
  ghosttydark: 'ghostty',
  tangolight: 'tango',
  onehalfdark: 'One Half Dark',
  onehalflight: 'One Half Light',
  onedark: 'Atom One Dark',
  onelight: 'Atom One Light',
  monokai: 'Monokai Classic',
  githubdark: 'GitHub Dark Default',
  githublight: 'GitHub Light Default',
  tokyonightnight: 'TokyoNight',
  tokyonightlight: 'TokyoNight Day',
  solarizeddarkgogh: 'Solarized Dark',
  solarizedlightgogh: 'Solarized Light',
  solarizeddarcula: 'Solarized Dark',
  gruvboxdarkhard: 'Gruvbox Dark',
  gruvboxdarkmedium: 'Gruvbox Dark',
  gruvboxdarksoft: 'Gruvbox Dark',
  gruvboxlighthard: 'Gruvbox Light',
  gruvboxlightmedium: 'Gruvbox Light',
  gruvboxlightsoft: 'Gruvbox Light',
  everforestdarkmedium: 'Everforest Dark',
  everforestlightmedium: 'Everforest Light',
  kanagawagogh: 'Kanagawa',
  kanagawawave: 'Kanagawa',
  rosepinemoon: 'Rose Pine',
};

function normalizeThemeKey(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function namedTheme(name: string): TerminalPalette | undefined {
  const key = normalizeThemeKey(name);
  if (!key) return undefined;

  const alias = THEME_ALIASES[key];
  if (alias && TERMINAL_THEMES[alias]) return TERMINAL_THEMES[alias];

  return Object.entries(TERMINAL_THEMES).find(
    ([label]) => normalizeThemeKey(label) === key,
  )?.[1];
}
