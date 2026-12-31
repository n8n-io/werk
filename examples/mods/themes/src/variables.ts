/** Works out every colour the app has from a theme's 12, and writes the CSS. */
import {alpha, contrast, mix, over, readable} from './color';
import type {Colors, Theme} from './themes';

const TEXT = 4.5;
/** For large and secondary text, and the edges of controls. */
const SECONDARY = 3;

export type Mode = 'light' | 'dark';

/**
 * The app's colour variables for one side of a theme. A colour that's too faint where it's used as text is taken as far
 * towards white or black as it needs, and no further.
 */
export function variablesOf(c: Colors): Record<string, string> {
  const dark = contrast(c.bg, '#000000') < contrast(c.bg, '#ffffff');
  const pick = <T>(d: T, l: T): T => (dark ? d : l);
  const end = pick('#ffffff', '#000000');

  const surfaceSoft = mix(c.surface, pick(c.text, c.bg), pick(0.02, 0.5));
  const card = mix(c.surface, c.text, pick(0.045, 0.05));
  const strong = mix(c.surface, c.text, 0.09);
  const floor = pick(c.bg, mix(c.bg, c.text, 0.02));
  const grounds = [c.bg, c.surface, surfaceSoft, card, strong, floor];
  const read = (color: string, ratio = TEXT) => readable(color, grounds, ratio);

  const ink = read(mix(c.text, end, 0.35), 7);
  const text = read(c.text);
  const muted = read(c.muted);
  const soft = read(mix(c.muted, c.bg, 0.15));
  const selected = alpha(c.accent, pick(0.2, 0.13));
  const onSelected = grounds.map(g => over(selected, g));

  /** A tint behind text of its own colour, and that text. */
  const status = (color: string) => {
    const tint = alpha(color, pick(0.13, 0.1));

    return {
      soft: tint,
      ink: readable(
        color,
        [...grounds, ...grounds.map(g => over(tint, g))],
        TEXT,
      ),
    };
  };

  const success = status(c.green);
  const info = status(c.blue);
  const warning = status(c.yellow);
  const error = status(c.red);

  /** A filled button and the text on it. */
  const fill = (color: string) => {
    const inks = [c.bg, c.surface, '#ffffff', '#111111'];
    const on =
      inks.find(i => contrast(i, color) >= TEXT) ??
      inks.sort((a, b) => contrast(b, color) - contrast(a, color))[0]!;

    // Where even the best text is too faint, the fill gives way.
    return {fill: readable(color, [on], TEXT), on};
  };

  const primary = fill(c.accent);
  /** Pressed: further from its own text. */
  const press = ({fill: base, on}: {fill: string; on: string}) =>
    mix(base, contrast(on, '#000000') < 3 ? '#ffffff' : '#000000', 0.12);

  const danger = fill(error.ink);
  const accent1 = fill(c.purple);
  const accent2 = mix(c.surface, c.accent, pick(0.22, 0.14));
  const accent4 = fill(ink);

  const diff = (color: string) => ({
    line: alpha(color, pick(0.11, 0.09)),
    word: alpha(color, pick(0.12, 0.09)),
  });

  const insert = diff(c.green);
  const remove = diff(c.red);
  const code = [c.bg, c.surface, card];
  // A changed line, and a changed word marked on top of it.
  const lines = [insert, remove].flatMap(({line, word}) => {
    const changed = over(line, c.surface);

    return [changed, over(word, changed)];
  });

  const inCode = (color: string) => readable(color, [...code, ...lines], TEXT);
  const comment = inCode(mix(c.muted, c.bg, 0.15));

  const ansi = (color: string) => readable(color, [c.surface], TEXT);
  const faint = readable(mix(c.surface, c.text, 0.5), [c.surface], SECONDARY);
  const bright = (color: string) => ansi(mix(color, end, 0.2));

  return {
    '--color-canvas': c.bg,
    '--color-surface': c.surface,
    '--color-surface-soft': surfaceSoft,
    '--color-surface-card': card,
    '--color-surface-strong': strong,
    '--color-floor': floor,
    '--color-floor-hover': alpha(c.text, pick(0.09, 0.06)),
    '--color-selected': selected,
    '--color-on-selected': readable(ink, onSelected, TEXT),
    '--color-on-selected-muted': readable(muted, onSelected, TEXT),
    '--color-ink': ink,
    '--color-body-strong': ink,
    '--color-body': text,
    '--color-prose': text,
    '--color-muted': muted,
    '--color-muted-soft': soft,
    '--color-hairline': alpha(c.text, pick(0.15, 0.14)),
    '--color-hairline-soft': alpha(c.text, pick(0.09, 0.08)),
    '--color-hairline-strong': alpha(c.text, pick(0.25, 0.22)),
    '--color-input-border': read(mix(c.surface, c.text, 0.45), SECONDARY),
    '--color-primary': primary.fill,
    '--color-primary-active': press(primary),
    '--color-primary-border': 'var(--color-primary)',
    '--color-primary-disabled': strong,
    '--color-on-primary': primary.on,
    '--color-on-primary-active': 'var(--color-on-primary)',
    '--color-link-underline': read(c.accent, SECONDARY),
    '--color-danger': danger.fill,
    '--color-danger-active': press(danger),
    '--color-on-danger': danger.on,
    '--color-secondary-bg': 'var(--color-surface-card)',
    '--color-secondary-border': 'var(--color-hairline)',
    '--color-secondary-hover': 'var(--color-surface-strong)',
    '--color-accent-1': accent1.fill,
    '--color-on-accent-1': accent1.on,
    '--color-accent-2': accent2,
    '--color-on-accent-2': readable(ink, [accent2], TEXT),
    '--color-accent-3': 'var(--color-primary)',
    '--color-on-accent-3': 'var(--color-on-primary)',
    '--color-accent-4': accent4.fill,
    '--color-on-accent-4': accent4.on,
    '--color-attention': 'var(--color-primary)',
    '--color-on-attention': 'var(--color-on-primary)',
    '--color-attention-ring': alpha(c.accent, 0.45),
    '--color-attention-ink': read(c.accent),
    '--color-unread': read(c.green, SECONDARY),
    '--color-unread-ring': alpha(c.green, 0.45),
    '--color-success-ink': success.ink,
    '--color-success-soft': success.soft,
    '--color-info-ink': info.ink,
    '--color-info-soft': info.soft,
    '--color-warning-ink': warning.ink,
    '--color-warning-soft': warning.soft,
    '--color-error-ink': error.ink,
    '--color-error-soft': error.soft,
    '--color-selection': alpha(c.accent, pick(0.3, 0.25)),
    '--color-focus-ring': read(c.accent, SECONDARY),
    '--color-overlay': alpha('#000000', pick(0.65, 0.4)),

    '--syntax-comment': comment,
    '--syntax-keyword': inCode(c.keyword ?? c.purple),
    '--syntax-string': inCode(c.string ?? c.green),
    '--syntax-function': inCode(c.function ?? c.blue),
    '--syntax-number': inCode(c.number ?? c.orange),
    '--syntax-property': inCode(c.property ?? c.cyan),
    '--syntax-punctuation': inCode(c.muted),
    '--color-code-bg': 'var(--color-surface)',
    '--color-code-gutter': soft,
    '--color-code-hunk': 'var(--color-surface-card)',
    '--color-diff-insert-line': insert.line,
    '--color-diff-insert-word': insert.word,
    '--color-diff-insert-ink': inCode(success.ink),
    '--color-diff-delete-line': remove.line,
    '--color-diff-delete-word': remove.word,
    '--color-diff-delete-ink': inCode(error.ink),

    '--ansi-black': faint,
    '--ansi-yellow': ansi(c.yellow),
    '--ansi-blue': ansi(c.blue),
    '--ansi-magenta': ansi(c.purple),
    '--ansi-cyan': ansi(c.cyan),
    '--ansi-white': readable(pick(c.text, muted), [c.surface], SECONDARY),
    '--ansi-bright-black': readable(c.muted, [c.surface], SECONDARY),
    '--ansi-bright-red': bright(c.red),
    '--ansi-bright-green': bright(c.green),
    '--ansi-bright-yellow': bright(c.yellow),
    '--ansi-bright-blue': bright(c.blue),
    '--ansi-bright-magenta': bright(c.purple),
    '--ansi-bright-cyan': bright(c.cyan),
    '--ansi-bright-white': ink,
  };
}

/** The side shown in a mode: its own, or the only one the theme has. */
export function sideOf(theme: Theme, mode: Mode): Colors {
  const side = theme[mode] ?? theme.dark ?? theme.light;
  if (!side) throw new Error(`The theme "${theme.id}" has no colours.`);

  return side;
}

/** What "Increase contrast" in Settings → Accessibility sets; a theme leaves these to it. */
const CONTRAST_OWNS = [
  '--color-prose',
  '--color-muted',
  '--color-muted-soft',
  '--color-hairline-soft',
  '--color-hairline',
  '--color-hairline-strong',
  '--color-input-border',
  '--color-focus-ring',
];

const block = (selector: string, entries: [string, string][]) =>
  `${selector} {\n${entries.map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`;

/** Both sides at once, so the app's own light and dark switch it without the mod. */
export function cssOf(theme: Theme): string {
  const sides = (['light', 'dark'] as const).map(mode => {
    const all = Object.entries(variablesOf(sideOf(theme, mode)));
    const root = `:root:root[data-color-mode='${mode}']`;

    return [
      block(
        root,
        all.filter(([k]) => !CONTRAST_OWNS.includes(k)),
      ),
      block(
        `${root}:not([data-increased-contrast])`,
        all.filter(([k]) => CONTRAST_OWNS.includes(k)),
      ),
    ].join('\n');
  });

  return [...sides, theme.css?.trim() ?? ''].join('\n');
}
