import {readdirSync, readFileSync, statSync} from 'node:fs';
import {mkdir, writeFile} from 'node:fs/promises';
import {dirname, join, relative} from 'node:path';

import {APP_DATA_DIR, LEGACY_APP_DATA_DIR} from '@n8n-werk/protocol/constants';

import {readJsonFileAsync} from '../stores/json-file';

/**
 * Where a canvas's look comes from, in order: the design saved for the project (one the agent read from the project or
 * the user named), the project's own design system as found here, else n8n (the kit's built-in tokens). A theme only
 * sets the few base colours and the font; the kit derives the rest from them. Pages follow the app's light or dark
 * mode, so a theme's surface and ink apply in the mode they were made for and its accent, font and corners in both.
 */
export interface ThemeTokens {
  /** Page and box background. */
  surface?: string;
  /** Headings and box titles. */
  ink?: string;
  /** The one accent. */
  primary?: string;
  /** Problems and issues. */
  danger?: string;
  /** Hairlines; derived from ink and surface when not given. */
  hairline?: string;
  /** Secondary text; derived when not given. */
  muted?: string;
  /** Text on the accent; white or ink, whichever reads better, when not given. */
  onPrimary?: string;
  /** Corner radius of boxes, e.g. "6px". */
  radius?: string;
  /** The font family for text, e.g. "Geist, system-ui"; only fonts on the user's computer load. */
  font?: string;
  /** The same roles for dark mode; without it dark mode keeps the kit's surfaces with this theme's accent. */
  dark?: Omit<ThemeTokens, 'radius' | 'font' | 'dark'>;
}

/** Built-in styles the user can name. n8n is the kit itself. Others are close approximations of public looks. */
export const NAMED_THEMES: Record<string, ThemeTokens | null> = {
  n8n: null,
  linear: {
    surface: '#ffffff',
    ink: '#0f1011',
    primary: '#5e6ad2',
    danger: '#c52828',
    onPrimary: '#ffffff',
    radius: '6px',
  },
  stripe: {
    surface: '#ffffff',
    ink: '#0a2540',
    primary: '#635bff',
    danger: '#df1b41',
    muted: '#697386',
    onPrimary: '#ffffff',
    radius: '6px',
  },
  github: {
    surface: '#ffffff',
    ink: '#1f2328',
    primary: '#0969da',
    danger: '#cf222e',
    muted: '#59636e',
    hairline: '#d1d9e0',
    onPrimary: '#ffffff',
    radius: '6px',
  },
  vercel: {
    surface: '#ffffff',
    ink: '#171717',
    primary: '#171717',
    danger: '#e5484d',
    muted: '#666666',
    hairline: '#ebebeb',
    onPrimary: '#ffffff',
    radius: '8px',
  },
};

export type ThemeChoice = string | ThemeTokens;

/** Which theme a page got, and why, for the tool's result. */
export interface ResolvedTheme {
  tokens: ThemeTokens | null;
  source: string;
}

// ---------------------------------------------------------------------------------------------------------- CSS

const safe = (v: string): string => v.replace(/[;{}<>]/g, '');

/** Whether a colour written as hex is a dark one; anything else counts as light. */
function isDark(colour: string | undefined): boolean {
  const m = /^#([0-9a-f]{3,8})$/i.exec(colour?.trim() ?? '');
  if (!m) return false;
  const h = m[1]!;
  const [r, g, b] =
    h.length < 6
      ? [0, 1, 2].map(i => parseInt(h[i]! + h[i]!, 16))
      : [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));

  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! < 110;
}

/** The CSS that puts a theme over the kit's n8n tokens, for light and dark mode; empty for n8n. */
export function themeCss(t: ThemeTokens | null): string {
  if (!t) return '';
  const {dark, radius, font, ...own} = t;
  const accent = {
    primary: own.primary,
    danger: own.danger,
    onPrimary: own.onPrimary,
  };

  // A design made dark is the dark look; the other mode keeps the kit's surfaces and takes its accent.
  const day = isDark(own.surface) ? accent : own;
  const night = dark
    ? {...accent, ...dark}
    : isDark(own.surface)
      ? own
      : accent;

  const shared: string[] = [];

  if (radius)
    shared.push(
      `--radius-control: ${safe(radius)};`,
      `--radius-card: calc(${safe(radius)} + 4px);`,
    );
  if (font)
    shared.push(
      `--font-sans: ${safe(font)}, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;`,
    );

  return `:root { ${[...colours(day), ...shared].join(' ')} } :root[data-mode="dark"] { ${colours(night).join(' ')} }`;
}

/** One mode's colours as declarations, with the kit's other tokens derived from them. */
function colours(t: Omit<ThemeTokens, 'radius' | 'font' | 'dark'>): string[] {
  const v: string[] = [];

  const set = (name: string, value: string | undefined) => {
    if (value) v.push(`--color-${name}: ${safe(value)};`);
  };

  const mix = (a: string, pct: number, b: string) =>
    `color-mix(in srgb, var(--color-${a}) ${pct}%, var(--color-${b}))`;

  set('surface', t.surface);
  set('ink', t.ink);
  set('primary', t.primary);
  set('danger', t.danger);

  if (t.surface || t.ink) {
    v.push(
      `--color-canvas: ${mix('ink', 2, 'surface')};`,
      `--color-surface-soft: ${mix('ink', 3, 'surface')};`,
      `--color-surface-card: ${mix('ink', 5, 'surface')};`,
      `--color-selected: ${mix('ink', 8, 'surface')};`,
      `--color-body: ${mix('ink', 88, 'surface')};`,
    );

    v.push(
      t.muted
        ? `--color-muted: ${safe(t.muted)};`
        : `--color-muted: ${mix('ink', 62, 'surface')};`,
    );

    v.push(`--color-muted-soft: ${mix('muted', 75, 'surface')};`);
    v.push(
      t.hairline
        ? `--color-hairline: ${safe(t.hairline)};`
        : `--color-hairline: ${mix('ink', 11, 'surface')};`,
    );

    v.push(`--color-hairline-strong: ${mix('hairline', 70, 'ink')};`);
  }

  if (t.primary) {
    v.push(
      `--color-on-primary: ${t.onPrimary ? safe(t.onPrimary) : 'var(--color-surface)'};`,
      `--color-warning-soft: ${mix('primary', 14, 'surface')};`,
      `--color-warning-ink: ${mix('primary', 70, 'ink')};`,
      `--series-1: var(--color-primary);`,
      `--series-5: ${mix('primary', 35, 'surface')};`,
    );
  }

  if (t.danger)
    v.push(
      `--color-error-soft: ${mix('danger', 10, 'surface')};`,
      `--color-error-ink: var(--color-danger);`,
      `--series-3: var(--color-danger);`,
    );
  v.push(
    `--series-2: var(--color-ink);`,
    `--series-4: var(--color-muted-soft);`,
    `--series-6: var(--color-hairline-strong);`,
  );

  return v;
}

// ------------------------------------------------------------------------------------------ the project's tokens

const SKIP = new Set([
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  APP_DATA_DIR,
  LEGACY_APP_DATA_DIR,
  '.rokura',
  '.turbo',
  '.next',
  '.nuxt',
  '.svelte-kit',
  'coverage',
  'vendor',
  '.pnpm-store',
  '.stable',
  'target',
  'Pods',
]);

const MAX_DEPTH = 7;
const MAX_FILES = 600;
const MAX_SIZE = 300_000;

/**
 * Stylesheets in the project, nearest first, skipping build output and dependencies; and the files that may say which
 * of several themes is on (HTML pages, and scripts with "theme" in their name).
 */
function projectFiles(root: string): {css: string[]; hints: string[]} {
  const found: string[] = [];
  const hints: string[] = [];
  let seen = 0;
  let level = [root];

  for (let depth = 0; depth <= MAX_DEPTH && level.length; depth++) {
    const next: string[] = [];

    for (const dir of level) {
      let entries;

      try {
        entries = readdirSync(dir, {withFileTypes: true});
      } catch {
        continue;
      }

      for (const e of entries) {
        if (++seen > MAX_FILES * 20) return {css: found, hints};

        if (e.isDirectory()) {
          if (!SKIP.has(e.name) && !e.name.startsWith('.'))
            next.push(join(dir, e.name));
        } else if (/\.(css|scss|pcss)$/i.test(e.name)) {
          found.push(join(dir, e.name));
          if (found.length >= MAX_FILES) return {css: found, hints};
        } else if (
          hints.length < 50 &&
          (/\.html?$/i.test(e.name) || /theme.*\.[cm]?[jt]sx?$/i.test(e.name))
        ) {
          hints.push(join(dir, e.name));
        }
      }
    }

    level = next;
  }

  return {css: found, hints};
}

const COLOR =
  /^(#[0-9a-f]{3,8}|(rgba?|hsla?|oklch|oklab|lab|lch|color|color-mix)\(.+\))$/i;

const HSL_TRIPLE = /^-?[\d.]+(deg)?\s+[\d.]+%\s+[\d.]+%(\s*\/\s*[\d.]+%?)?$/;

/**
 * Custom properties declared on :root or in a Tailwind @theme block, by theme: "" for the plain root, else the name
 * in `:root[data-theme='x']` or `:root.x`. Dark-mode blocks and nested selectors are left out.
 */
function rootProperties(css: string): Map<string, Map<string, string>> {
  const themes = new Map<string, Map<string, string>>();
  const block =
    /(^|[\s,}])(:root((?:\[[^\]]+\]|\.[\w-]+)*)|@theme(?:\s+inline)?)\s*\{([^}]*)\}/g;

  let m: RegExpExecArray | null;

  while ((m = block.exec(css))) {
    const qualifier = m[3] ?? '';
    // A :root inside a dark-mode selector or media query isn't the default look.
    const before = css.slice(Math.max(0, m.index - 80), m.index);
    if (
      /dark/i.test(qualifier) ||
      /(\.dark|dark\b|prefers-color-scheme:\s*dark)[^}]*$/i.test(before)
    )
      continue;
    const name =
      /\[data-(?:theme|mode)\s*=\s*['"]?([\w-]+)/.exec(qualifier)?.[1] ??
      /\.(?:theme-)?([\w-]+)/.exec(qualifier)?.[1] ??
      '';

    const props = themes.get(name) ?? new Map<string, string>();
    themes.set(name, props);
    const decl = /--([\w-]+)\s*:\s*([^;]+);?/g;
    let d: RegExpExecArray | null;
    while ((d = decl.exec(m[4]!))) props.set(d[1]!, d[2]!.trim());
  }

  return themes;
}

function resolveValue(
  value: string,
  props: Map<string, string>,
  depth = 0,
): string | undefined {
  const ref = /^var\(\s*--([\w-]+)\s*(,\s*([^)]+))?\)$/.exec(value);

  if (ref) {
    const next = props.get(ref[1]!) ?? ref[3]?.trim();

    return next && depth < 4 ? resolveValue(next, props, depth + 1) : undefined;
  }

  if (HSL_TRIPLE.test(value)) return `hsl(${value})`;

  return COLOR.test(value) && !/var\(/.test(value) ? value : undefined;
}

/** For each role, names that fill it, best first. Names are matched without a leading "color-". */
type Role = Exclude<keyof ThemeTokens, 'font' | 'dark'>;

const ROLES: Record<Role, RegExp[]> = {
  surface: [
    /^surface$/,
    /^(background|bg)$/,
    /^(bg|background|surface)-(default|base|primary|page|canvas)$/,
    /^(page|canvas)$/,
  ],
  ink: [
    /^ink$/,
    /^(foreground|fg)$/,
    /^text$/,
    /^(text|fg|foreground)-(default|base|primary|strong)$/,
  ],
  primary: [
    /^primary$/,
    /^brand$/,
    /^(primary|brand)-(500|600|base|default)$/,
    /^accent$/,
  ],
  danger: [
    /^(destructive|danger|error)$/,
    /^(destructive|danger|error)-(500|600|base|default)$/,
  ],
  hairline: [/^(border|hairline|divider|line)$/, /^border-(default|base)$/],
  muted: [
    /^(muted-foreground|text-muted|muted-text|text-secondary|fg-muted)$/,
    /^muted$/,
  ],
  onPrimary: [/^(primary-foreground|on-primary)$/],
  radius: [/^radius$/],
};

/** The theme a stylesheet's custom properties describe, or null when they don't name an accent and a base colour. */
function tokensFromProperties(props: Map<string, string>): ThemeTokens | null {
  const t: ThemeTokens = {};
  const names = [...props.keys()];

  for (const [role, patterns] of Object.entries(ROLES) as [Role, RegExp[]][]) {
    for (const p of patterns) {
      const name = names.find(n => p.test(n.replace(/^color-/, '')));
      if (!name) continue;
      const raw = props.get(name)!;
      const value =
        role === 'radius'
          ? /^[\d.]+(px|rem|em)$/.test(raw)
            ? raw
            : undefined
          : resolveValue(raw, props);

      if (value) {
        t[role] = value;
        break;
      }
    }
  }

  if (!t.primary || !(t.ink || t.surface)) return null;

  return t;
}

/** How well a theme fills the roles; detection keeps the best file rather than mixing files. */
const score = (t: ThemeTokens): number => Object.keys(t).length;

interface Detected {
  tokens: ThemeTokens;
  file: string;
  /** Which of several themes, when the stylesheet names it. */
  theme?: string;
}

/** Theme names the project's pages and theme scripts mention as strings, i.e. the ones it switches on. */
function mentionedThemes(hints: string[], names: Set<string>): Set<string> {
  const on = new Set<string>();
  if (!names.size) return on;

  for (const file of hints) {
    try {
      if (statSync(file).size > MAX_SIZE) continue;
      const text = readFileSync(file, 'utf8');
      for (const name of names)
        if (new RegExp(`['"\`]${name.replace(/[-]/g, '\\-')}['"\`]`).test(text))
          on.add(name);
    } catch {
      // Unreadable; skip it.
    }
  }

  return on;
}

const detected = new Map<
  string,
  {at: number; result: Detected | null; mtime: number}
>();

const RECHECK_MS = 60_000;

/** The project's own design tokens, if it has any, from the stylesheet that fills the most roles. Cached per project. */
function detectProjectTheme(projectDir: string): Detected | null {
  const hit = detected.get(projectDir);
  const now = Date.now();

  if (hit) {
    const mtime = hit.result ? mtimeOf(hit.result.file) : 0;
    if (now - hit.at < RECHECK_MS && mtime === hit.mtime) return hit.result;
  }

  // Every candidate, ranked as the cascade would apply them: a named theme the code switches on overrides the plain
  // :root, which beats named themes nothing switches on; then the one that fills the most roles wins.
  const {css, hints} = projectFiles(projectDir);
  const candidates: (Detected & {rank: number})[] = [];

  for (const file of css) {
    try {
      if (statSync(file).size > MAX_SIZE) continue;

      for (const [theme, props] of rootProperties(readFileSync(file, 'utf8'))) {
        const tokens = tokensFromProperties(props);
        if (tokens)
          candidates.push({tokens, file, theme: theme || undefined, rank: 0});
      }
    } catch {
      // Unreadable; try the next.
    }
  }

  const on = mentionedThemes(
    hints,
    new Set(candidates.flatMap(c => (c.theme ? [c.theme] : []))),
  );

  for (const c of candidates)
    c.rank = (c.theme ? (on.has(c.theme) ? 300 : 0) : 200) + score(c.tokens);
  const best =
    candidates.sort((a, b) => b.rank - a.rank).map(({rank: _, ...c}) => c)[0] ??
    null;

  detected.set(projectDir, {
    at: now,
    result: best,
    mtime: best ? mtimeOf(best.file) : 0,
  });

  return best;
}

function mtimeOf(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return -1;
  }
}

// ---------------------------------------------------------------------------------------- the user's saved choice

/** The style the user named for each project, so they say it once. Kept in the app's data folder, not the repo. */
export class ThemeChoices {
  constructor(private readonly file: string) {}

  private async all(): Promise<Record<string, ThemeChoice>> {
    return readJsonFileAsync<Record<string, ThemeChoice>>(
      this.file,
      () => ({}),
    );
  }

  async get(projectDir: string): Promise<ThemeChoice | undefined> {
    return (await this.all())[projectDir];
  }

  /** Saves a choice; "project" forgets it, going back to the project's own design system. */
  async set(projectDir: string, choice: ThemeChoice): Promise<void> {
    const all = await this.all();
    if (choice === 'project') delete all[projectDir];
    else all[projectDir] = choice;
    await mkdir(dirname(this.file), {recursive: true});
    await writeFile(this.file, JSON.stringify(all, null, 2));
  }
}

/** The theme for a page: this call's choice, else the saved one, else the project's tokens, else n8n. */
export async function resolveTheme({
  choice,
  choices,
  projectDir,
  projectKey,
}: {
  choice?: ThemeChoice;
  choices?: ThemeChoices;
  projectDir?: string;
  /** Stable key for saving/recalling the project's chosen theme when `projectDir` is absent (e.g. cloud-only repo). */
  projectKey?: string;
}): Promise<ResolvedTheme> {
  const keyForChoice = projectDir ?? projectKey;
  if (choice !== undefined && keyForChoice && choices)
    await choices.set(keyForChoice, choice).catch(() => {});
  const named =
    choice ??
    (keyForChoice && choices ? await choices.get(keyForChoice) : undefined);

  if (typeof named === 'object')
    return {
      tokens: named,
      source: 'the design saved for this project',
    };

  if (typeof named === 'string' && named !== 'project') {
    const key = named.toLowerCase();
    if (key in NAMED_THEMES)
      return {
        tokens: NAMED_THEMES[key]!,
        source: `the ${key} style the user named (saved for this project)`,
      };
  }

  const found = projectDir ? detectProjectTheme(projectDir) : null;
  if (found)
    return {
      tokens: found.tokens,
      source: `the project's design system, from ${relative(projectDir!, found.file)}${found.theme ? ` (the ${found.theme} theme)` : ''}`,
    };

  return {
    tokens: null,
    source:
      'n8n, the default: no design is saved for this project and none was found in its stylesheets',
  };
}
