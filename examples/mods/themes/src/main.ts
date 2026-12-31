import type {} from '../../../../packages/host/skills/mod-author/werk';
import {openPicker, PICKER_CSS, type Picker} from './picker';
import {THEMES} from './themes';
import {cssOf} from './variables';

const KEY = 'theme';
/** How long moving through the list may rest before editors and terminals are repainted too. */
const REPAINT_MS = 120;

const known = (id: unknown): string | null =>
  THEMES.find(t => t.id === id)?.id ?? null;

let kept = known(werk.storage.get(KEY));
let shown: string | null = null;
let remove: (() => void) | undefined;
let picker: Picker | undefined;
let repaintTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Editors, terminals and diagrams take plain colour values, which the app reads again when its own theme changes. There
 * is nothing in `werk` to say that the colours changed, so this tells the app its stored theme did: it reads it, finds
 * the same one, and repaints. Where the app stops listening for that, they follow at the next light or dark switch.
 */
function repaint() {
  clearTimeout(repaintTimer);
  dispatchEvent(new StorageEvent('storage', {key: 'rokura:theme'}));
}

/** Shows a theme, or Werk's own for null. */
function show(id: string | null) {
  if (id === shown) return false;
  const theme = THEMES.find(t => t.id === id);
  // The new one first, so Werk's own colours never come through between two themes.
  const next = theme && werk.ui.style(cssOf(theme));
  remove?.();
  remove = next;
  shown = id;

  return true;
}

function apply(id: string | null) {
  if (show(id)) repaint();
}

function keep(id: string | null) {
  kept = id;
  if (id) werk.storage.set(KEY, id);
  else werk.storage.delete(KEY);
  apply(id);
}

function choose() {
  if (picker) return;
  picker = openPicker(werk.ui.root(), {
    themes: THEMES,
    current: kept,
    refocus() {
      werk.focus.set('composer');
    },
    preview(id) {
      if (!show(id)) return;
      clearTimeout(repaintTimer);
      repaintTimer = setTimeout(repaint, REPAINT_MS);
    },
    done(id) {
      picker = undefined;
      clearTimeout(repaintTimer);
      keep(id);
      // A preview may have been shown and not yet repainted.
      repaint();
    },
  });
}

/**
 * What the palette also finds a command by. It looks for what's typed as one piece, which the colon in a title breaks:
 * "theme drac" would find One Dark by its letters before Dracula. So each has its phrases without one.
 */
const keywords = (...names: string[]) =>
  `${names.map(n => `theme ${n}`).join(' ')} themes color colour appearance`;

werk.ui.style(PICKER_CSS);
apply(kept);

werk.commands.register({
  id: 'choose',
  title: 'Theme: Choose…',
  // First, so "themes" finds the list before any one theme.
  keywords: `themes ${keywords('choose', 'picker', 'preview')}`,
  run: choose,
});

for (const theme of THEMES)
  werk.commands.register({
    id: `use-${theme.id}`,
    title: `Theme: ${theme.name}`,
    keywords: keywords(theme.name),
    run: () => {
      picker?.close(false);
      keep(theme.id);
    },
  });

werk.commands.register({
  id: 'own',
  title: 'Theme: Werk’s own',
  keywords: keywords('own', 'werk’s own', 'default', 'reset', 'off', 'n8n'),
  run: () => {
    picker?.close(false);
    keep(null);
  },
});

werk.onStop(() => {
  picker?.close(false);
  clearTimeout(repaintTimer);
  // Taken out here, before the repaint, so editors and terminals read Werk's own colours.
  if (show(null)) repaint();
});
