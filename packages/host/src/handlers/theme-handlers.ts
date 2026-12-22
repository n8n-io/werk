import {
  type FSWatcher,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  watch,
  writeFileSync,
} from 'node:fs';
import {extname, join, relative, resolve} from 'node:path';

import {loopHome} from '@n8n-werk/mcp';
import type {UserTheme} from '@n8n-werk/protocol/host-api/ipc';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';
import {requireDesktop} from '../env';

type ThemeDeps = Pick<AppContext, 'env' | 'events'>;

/** Bigger files are skipped: a theme is a page of variables, not a stylesheet for the whole app. */
const MAX_CSS_BYTES = 256 * 1024;
const MAX_THEMES = 50;
/** Images a theme's CSS points at, inlined: the window can't load files, and the CSS is cached for the next start. */
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
};

/** The example the folder starts with, so there's something to copy and something to pick. */
const EXAMPLE_CSS = `/*
 * A theme is a folder here with a theme.css in it; the folder's name is the theme's name.
 * Pick it in Settings → Editor. Saving this file restyles the app straight away.
 *
 * Set any of n8n's colour variables; whatever you leave out stays as n8n has it.
 * \`color-scheme: dark\` (or light) means the theme only comes in that mode.
 * For a theme with both, put each mode's colours under :root[data-color-mode='light'] and
 * :root[data-color-mode='dark'] instead.
 */
:root {
  color-scheme: dark;

  /* The window behind everything, and background layers painted over it (or none). */
  --color-canvas: #0d0b0a;
  --canvas-image: radial-gradient(ellipse at 85% 110%, rgb(255 140 50 / 22%), transparent 55%);

  /*
   * What's behind Home and a new thread instead of n8n's dots: any CSS background, or none.
   * An image in this folder works too: url('backdrop.png') center / cover.
   */
  --backdrop: radial-gradient(circle at 100% 100%, rgb(255 154 74 / 30%), transparent 60%);

  /* Panels, cards and the sidebar's floor. */
  --color-surface: #171310;
  --color-surface-soft: #1b1612;
  --color-surface-card: #211b16;
  --color-floor: #110e0c;

  /* Lines, text and the accent. */
  --color-hairline: rgb(255 180 110 / 14%);
  --color-hairline-soft: rgb(255 180 110 / 8%);
  --color-ink: #f5ece2;
  --color-body: #f5ece2;
  --color-prose: #e8dccf;
  --color-muted: #c9b9a9;
  --color-muted-soft: #a8988a;
  --color-primary: #ff9a4a;
  --color-on-primary: #1a120b;
}
`;

/** Catppuccin Mocha, from Catppuccin.catppuccin-vsc: a ready theme to pick, or to start from. */
const CATPPUCCIN_MOCHA_CSS = `/*
 * Catppuccin Mocha, after the VS Code theme (Catppuccin.catppuccin-vsc), with its mauve accent.
 * Palette: https://catppuccin.com/palette. Copy this folder and change the colours to make your own.
 */
:root {
  color-scheme: dark;

  /* crust, mantle, base, surface 0–2 */
  --color-canvas: #181825;
  --canvas-image: none;

  --color-surface: #1e1e2e;
  --color-surface-soft: #232334;
  --color-surface-card: #262637;
  --color-surface-strong: #313244;
  --color-floor: #181825;
  --color-floor-hover: #313244;
  --color-selected: #45475a;
  --color-on-selected: #cdd6f4;
  --color-on-selected-muted: #bac2de;

  /* lines and text: surface 1–2, overlay, subtext, text */
  --color-hairline: #313244;
  --color-hairline-soft: #262637;
  --color-hairline-strong: #45475a;
  --color-input-border: #45475a;
  --color-ink: #cdd6f4;
  --color-body-strong: #cdd6f4;
  --color-body: #cdd6f4;
  --color-prose: #bac2de;
  --color-muted: #a6adc8;
  --color-muted-soft: #9399b2;

  /* mauve accent, red, green */
  --color-primary: #cba6f7;
  --color-primary-active: #b4befe;
  --color-primary-disabled: #313244;
  --color-on-primary: #11111b;
  --color-attention-ring: rgb(203 166 247 / 45%);
  --color-danger: #f38ba8;
  --color-unread: #a6e3a1;
  --color-unread-ring: rgb(166 227 161 / 45%);
  --color-selection: rgb(147 153 178 / 25%);
  --color-focus-ring: rgb(203 166 247 / 70%);

  --color-code-bg: #181825;
  --syntax-comment: #9399b2;
  --syntax-keyword: #cba6f7;
  --syntax-string: #a6e3a1;
  --syntax-function: #89b4fa;
  --syntax-number: #fab387;
  --syntax-property: #b4befe;
  --syntax-punctuation: #9399b2;
  --color-diff-insert-ink: #a6e3a1;
  --color-diff-delete-ink: #f38ba8;

  --ansi-yellow: #f9e2af;
  --ansi-blue: #89b4fa;
  --ansi-magenta: #f5c2e7;
  --ansi-cyan: #94e2d5;
}
`;

/** What a new themes folder starts with: folder name → theme.css. */
const STARTER_THEMES: Record<string, string> = {
  example: EXAMPLE_CSS,
  catppuccin: CATPPUCCIN_MOCHA_CSS,
};

export const themesDir = (
  env?: Pick<AppContext['env'], 'cloudOnly' | 'dataDir'>,
) =>
  env?.cloudOnly ? join(env.dataDir, 'themes') : join(loopHome(), 'themes');

const readable = (id: string) => {
  const words = id.replace(/[-_]+/g, ' ').trim();

  return words.charAt(0).toUpperCase() + words.slice(1);
};

/**
 * Swaps `url(...)` pointing at an image in the theme's folder for the image itself. Anything else (web addresses,
 * data URLs, files outside the folder, images over the budget) is left as written.
 */
export function inlineImages(css: string, folder: string): string {
  let budget = MAX_IMAGE_BYTES;

  return css.replace(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)/g,
    (match, _quote: string, ref: string) => {
      const type = IMAGE_TYPES[extname(ref).toLowerCase()];
      if (!type || /^[a-z][\w+.-]*:/i.test(ref)) return match;
      const file = resolve(folder, ref);
      if (relative(folder, file).startsWith('..')) return match;

      try {
        const size = statSync(file).size;
        if (size > budget) return match;
        budget -= size;

        return `url('data:${type};base64,${readFileSync(file).toString('base64')}')`;
      } catch {
        return match;
      }
    },
  );
}

export function readThemes(dir: string = themesDir()): UserTheme[] {
  if (!existsSync(dir)) return [];
  const themes: UserTheme[] = [];

  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    if (themes.length >= MAX_THEMES) break;
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    const folder = join(dir, entry.name);
    const file = join(folder, 'theme.css');

    try {
      if (statSync(file).size > MAX_CSS_BYTES) continue;
      themes.push({
        id: entry.name,
        name: readable(entry.name),
        css: inlineImages(readFileSync(file, 'utf8'), folder),
      });
    } catch {
      // A folder without a theme.css (yet) isn't a theme.
    }
  }

  return themes.sort((a, b) => a.name.localeCompare(b.name));
}

export function themeHandlers(
  ctx: ThemeDeps,
): Pick<Handlers, 'themes' | 'openThemes'> {
  let watcher: FSWatcher | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // Watched from the first time anyone asks, so edits restyle the app as they're saved.
  const watchThemes = (dir: string) => {
    if (watcher || !existsSync(dir)) return;

    try {
      watcher = watch(dir, {recursive: true}, () => {
        clearTimeout(timer);
        timer = setTimeout(() => ctx.events.push('themesChanged', null), 100);
      });

      watcher.on('error', () => {
        watcher?.close();
        watcher = undefined;
      });

      watcher.unref();
    } catch {
      watcher = undefined;
    }
  };

  return {
    async themes() {
      const dir = themesDir(ctx.env);
      watchThemes(dir);

      return readThemes(dir);
    },
    async openThemes() {
      const dir = themesDir(ctx.env);

      if (!existsSync(dir)) {
        for (const [name, css] of Object.entries(STARTER_THEMES)) {
          mkdirSync(join(dir, name), {recursive: true});
          writeFileSync(join(dir, name, 'theme.css'), css);
        }
      }

      watchThemes(dir);
      const error = await requireDesktop(ctx.env).openPath(dir);
      if (error) throw new Error(error);
    },
  };
}
