/**
 * The themes, in the order they are offered. To add one, add an object here (12 colours for each side it has) and run
 * `node build.mjs`.
 *
 * The dark sides are the colours of https://github.com/sudoish/pi-themes (MIT, Copyright (c) 2026 Thiago Pacheco). The
 * light sides are not from there: see each one.
 */

/** The 12 colours a side is made of. The last five names are optional, for the colours of code. */
export interface Colors {
  /** The page behind everything. */
  bg: string;
  /** Cards, the chat, code. */
  surface: string;
  text: string;
  /** Secondary text. */
  muted: string;
  /** Buttons, the cursor's selection, what asks for you. */
  accent: string;
  red: string;
  green: string;
  yellow: string;
  blue: string;
  purple: string;
  cyan: string;
  orange: string;
  keyword?: string;
  string?: string;
  function?: string;
  number?: string;
  property?: string;
}

export interface Theme {
  /** Lowercase letters, digits and "-": it names the palette command and is what's kept. */
  id: string;
  name: string;
  /** A theme with one side only is shown with it in both light and dark mode. */
  dark?: Colors;
  light?: Colors;
  /** Extra rules, for what has no colour of its own. Use the app's variables, so both sides stay readable. */
  css?: string;
}

/** What the agent wrote: the one part of the page a theme's extra rules may rely on. */
const CHAT = '[data-nav-region="transcript"]';

// Atom's One Light: https://github.com/atom/one-light-syntax.
const ONE_LIGHT: Colors = {
  bg: '#f0f0f1',
  surface: '#fafafa',
  text: '#383a42',
  muted: '#696c77',
  accent: '#4078f2',
  red: '#e45649',
  green: '#50a14f',
  yellow: '#c18401',
  blue: '#4078f2',
  purple: '#a626a4',
  cyan: '#0184bc',
  orange: '#986801',
  property: '#e45649',
};

export const THEMES: readonly Theme[] = [
  {
    id: 'babi',
    name: 'Babi',
    dark: {
      bg: '#1a1d23',
      surface: '#22262d',
      text: '#c3c8d2',
      muted: '#8f97a5',
      accent: '#ff4fa3',
      red: '#f4614d',
      green: '#3fe0a0',
      yellow: '#e5c07b',
      blue: '#61afef',
      purple: '#c678dd',
      cyan: '#56b6c2',
      orange: '#d19a66',
      keyword: '#ff4fa3',
      string: '#98c379',
      property: '#d7dae0',
    },
    // Babi has no light side of its own: this one was made for this mod, from One Light.
    light: {
      ...ONE_LIGHT,
      accent: '#c4176f',
      red: '#c2371f',
      green: '#0d7d54',
      keyword: '#c4176f',
      property: undefined,
    },
    css: `
${CHAT} :is(h1, h2, h3) { color: var(--color-attention-ink); }
${CHAT} :is(h4, h5, h6, th) { color: var(--color-success-ink); }
${CHAT} strong { color: var(--syntax-number); }
${CHAT} :not(pre) > code { color: var(--color-success-ink); }
${CHAT} li::marker { color: var(--color-attention-ink); }
`,
  },
  {
    id: 'dracula',
    name: 'Dracula',
    dark: {
      bg: '#282a36',
      surface: '#303241',
      text: '#f8f8f2',
      muted: '#b4b7c9',
      accent: '#bd93f9',
      red: '#ff5555',
      green: '#50fa7b',
      yellow: '#f1fa8c',
      blue: '#8be9fd',
      purple: '#bd93f9',
      cyan: '#8be9fd',
      orange: '#ffb86c',
      keyword: '#ff79c6',
      string: '#f1fa8c',
      function: '#50fa7b',
      number: '#bd93f9',
    },
    // Alucard, Dracula's own light theme: https://draculatheme.com/spec.
    light: {
      bg: '#f5f1e0',
      surface: '#fffbeb',
      text: '#1f1f1f',
      muted: '#6c664b',
      accent: '#644ac9',
      red: '#cb3a2a',
      green: '#14710a',
      yellow: '#846e15',
      blue: '#036a96',
      purple: '#644ac9',
      cyan: '#036a96',
      orange: '#a34d14',
      keyword: '#a3144d',
      string: '#846e15',
      function: '#14710a',
      number: '#644ac9',
    },
  },
  {
    id: 'gruvbox',
    name: 'Gruvbox',
    dark: {
      bg: '#282828',
      surface: '#32302f',
      text: '#ebdbb2',
      muted: '#bdae93',
      accent: '#83a598',
      red: '#fb4934',
      green: '#b8bb26',
      yellow: '#fabd2f',
      blue: '#83a598',
      purple: '#d3869b',
      cyan: '#8ec07c',
      orange: '#fe8019',
      keyword: '#fb4934',
      function: '#8ec07c',
      number: '#d3869b',
      property: '#83a598',
    },
    // Gruvbox's light mode, with its darker ("faded") colours: https://github.com/morhetz/gruvbox.
    light: {
      bg: '#f2e5bc',
      surface: '#fbf1c7',
      text: '#3c3836',
      muted: '#665c54',
      accent: '#076678',
      red: '#9d0006',
      green: '#79740e',
      yellow: '#b57614',
      blue: '#076678',
      purple: '#8f3f71',
      cyan: '#427b58',
      orange: '#af3a03',
      keyword: '#9d0006',
      function: '#427b58',
      number: '#8f3f71',
      property: '#076678',
    },
  },
  {
    id: 'one-dark',
    name: 'One Dark',
    dark: {
      bg: '#282c34',
      surface: '#2e333d',
      text: '#abb2bf',
      muted: '#8f97a5',
      accent: '#61afef',
      red: '#e06c75',
      green: '#98c379',
      yellow: '#e5c07b',
      blue: '#61afef',
      purple: '#c678dd',
      cyan: '#56b6c2',
      orange: '#d19a66',
      property: '#e06c75',
    },
    light: ONE_LIGHT,
  },
];
