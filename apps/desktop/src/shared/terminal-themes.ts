/** Ghostty's dark palette with the higher selection contrast that Orca uses. */
export const GHOSTTY_DARK = {
  background: '#282c34',
  foreground: '#ffffff',
  cursor: '#ffffff',
  cursorAccent: '#282c34',
  selectionBackground: '#5a7898',
  selectionForeground: '#ffffff',
  black: '#1d1f21',
  red: '#cc6666',
  green: '#b5bd68',
  yellow: '#f0c674',
  blue: '#81a2be',
  magenta: '#b294bb',
  cyan: '#8abeb7',
  white: '#c5c8c6',
  brightBlack: '#666666',
  brightRed: '#d54e53',
  brightGreen: '#b9ca4a',
  brightYellow: '#e7c547',
  brightBlue: '#7aa6da',
  brightMagenta: '#c397d8',
  brightCyan: '#70c0b1',
  brightWhite: '#eaeaea',
};

const TANGO_LIGHT = {
  cursor: '#2e3434',
  cursorAccent: '#ffffff',
  background: '#ffffff',
  foreground: '#2e3434',
  selectionBackground: '#accef7',
  selectionForeground: '#2e3434',
  black: '#2e3436',
  red: '#cc0000',
  green: '#4e9a06',
  yellow: '#8e7700',
  blue: '#3465a4',
  magenta: '#75507b',
  cyan: '#05727e',
  white: '#6a6a6a',
  brightBlack: '#555753',
  brightRed: '#ef2929',
  brightGreen: '#1b7a1b',
  brightYellow: '#6d5a00',
  brightBlue: '#204a87',
  brightMagenta: '#ad7fa8',
  brightCyan: '#034b50',
  brightWhite: '#3d3d3d',
};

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
];

type Palette = typeof GHOSTTY_DARK;
type Row = [string, string, string, string, string, string, string, string];

/** Each row gives the text and selection colors, then the normal and bright ANSI colors. */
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
): Palette {
  const colors = [...normal, ...bright];

  return {
    ...GHOSTTY_DARK,
    background,
    foreground,
    cursor,
    cursorAccent,
    selectionBackground,
    selectionForeground,
    ...Object.fromEntries(ANSI.map((key, i) => [key, colors[i]])),
  };
}

// These values come from the terminal themes that Ghostty distributes.
// prettier-ignore
export const TERMINAL_THEMES = {
  ghostty: GHOSTTY_DARK,
  tango: TANGO_LIGHT,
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
  'GitHub Dark Default': palette(
    ['#0d1117', '#e6edf3', '#2f81f7', '#6fc1ff', '#e6edf3', '#0d1117'],
    ['#484f58', '#ff7b72', '#3fb950', '#d29922', '#58a6ff', '#bc8cff', '#39c5cf', '#b1bac4'],
    ['#6e7681', '#ffa198', '#56d364', '#e3b341', '#79c0ff', '#d2a8ff', '#56d4dd', '#ffffff'],
  ),
  'GitHub Light Default': palette(
    ['#ffffff', '#1f2328', '#0969da', '#3c9cff', '#1f2328', '#ffffff'],
    ['#24292f', '#cf222e', '#116329', '#4d2d00', '#0969da', '#8250df', '#1b7c83', '#6e7781'],
    ['#57606a', '#a40e26', '#1a7f37', '#633c01', '#218bff', '#a475f9', '#3192aa', '#8c959f'],
  ),
  'Gruvbox Dark': palette(
    ['#282828', '#ebdbb2', '#ebdbb2', '#282828', '#665c54', '#ebdbb2'],
    ['#282828', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#a89984'],
    ['#928374', '#fb4934', '#b8bb26', '#fabd2f', '#83a598', '#d3869b', '#8ec07c', '#ebdbb2'],
  ),
  'Gruvbox Light': palette(
    ['#fbf1c7', '#3c3836', '#3c3836', '#fbf1c7', '#3c3836', '#fbf1c7'],
    ['#fbf1c7', '#cc241d', '#98971a', '#d79921', '#458588', '#b16286', '#689d6a', '#7c6f64'],
    ['#928374', '#9d0006', '#79740e', '#b57614', '#076678', '#8f3f71', '#427b58', '#3c3836'],
  ),
  'Monokai Classic': palette(
    ['#272822', '#fdfff1', '#c0c1b5', '#8d8e82', '#57584f', '#fdfff1'],
    ['#272822', '#f92672', '#a6e22e', '#e6db74', '#fd971f', '#ae81ff', '#66d9ef', '#fdfff1'],
    ['#6e7066', '#f92672', '#a6e22e', '#e6db74', '#fd971f', '#ae81ff', '#66d9ef', '#fdfff1'],
  ),
  Nord: palette(
    ['#2e3440', '#d8dee9', '#eceff4', '#282828', '#eceff4', '#4c566a'],
    ['#3b4252', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#88c0d0', '#e5e9f0'],
    ['#596377', '#bf616a', '#a3be8c', '#ebcb8b', '#81a1c1', '#b48ead', '#8fbcbb', '#eceff4'],
  ),
  'Nord Light': palette(
    ['#e5e9f0', '#414858', '#7bb3c3', '#3b4252', '#d8dee9', '#4c556a'],
    ['#3b4252', '#bf616a', '#96b17f', '#c5a565', '#81a1c1', '#b48ead', '#7bb3c3', '#a5abb6'],
    ['#4c566a', '#bf616a', '#96b17f', '#c5a565', '#81a1c1', '#b48ead', '#82afae', '#eceff4'],
  ),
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

export function presetColors(
  name: Exclude<TerminalTheme, 'loop'>,
  colors: Record<string, string> | null,
): Palette {
  if (name !== 'auto') return TERMINAL_THEMES[name];

  const light = isLightTerminal(colors?.background ?? GHOSTTY_DARK.background);
  const theme = {...(light ? TANGO_LIGHT : GHOSTTY_DARK), ...colors};
  theme.cursor = colors?.cursor ?? theme.foreground;
  theme.cursorAccent = colors?.cursorAccent ?? theme.background;

  return theme;
}

export function namedTheme(name: string): Palette | undefined {
  const key = name.toLowerCase().replace(/[^a-z0-9]/g, '');

  return Object.entries(TERMINAL_THEMES).find(
    ([label]) => label.toLowerCase().replace(/[^a-z0-9]/g, '') === key,
  )?.[1];
}
