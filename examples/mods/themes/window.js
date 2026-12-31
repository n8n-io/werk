/* oxlint-disable */
// Made by build.mjs from src/. Do not edit.
// Colours from https://github.com/sudoish/pi-themes (MIT, Copyright (c) 2026 Thiago Pacheco).
(() => {
  // src/color.ts
  function parse(color) {
    const hex2 = /^#([\da-f]{3}|[\da-f]{6})$/i.exec(color.trim())?.[1];
    if (hex2) {
      const long = hex2.length === 3 ? hex2.replace(/./g, '$&$&') : hex2;
      const n = Number.parseInt(long, 16);
      return [n >> 16, (n >> 8) & 255, n & 255, 1];
    }
    const rgb = /^rgb\((\d+) (\d+) (\d+) \/ (\d+)%\)$/.exec(color.trim());
    if (!rgb) throw new Error(`Not a colour: "${color}". Write it as #rrggbb.`);
    const [, r, g, b, a] = rgb;
    return [Number(r), Number(g), Number(b), Number(a) / 100];
  }
  var hex = ([r, g, b]) =>
    `#${[r, g, b].map(n => Math.round(n).toString(16).padStart(2, '0')).join('')}`;
  function mix(a, b, t) {
    const [x, y] = [parse(a), parse(b)];
    return hex([0, 1, 2, 3].map(i => x[i] + (y[i] - x[i]) * t));
  }
  function alpha(color, opacity) {
    const [r, g, b] = parse(color);
    return `rgb(${r} ${g} ${b} / ${Math.round(opacity * 100)}%)`;
  }
  function over(top, below) {
    return mix(below, hex(parse(top)), parse(top)[3]);
  }
  function luminance(color) {
    const [r, g, b] = parse(color).map(n => {
      const c = n / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  function readable(color, grounds, ratio) {
    const worst = c => Math.min(...grounds.map(g => contrast(c, g)));
    if (worst(color) >= ratio) return color;
    const end = worst('#ffffff') > worst('#000000') ? '#ffffff' : '#000000';
    for (let t = 0.02; t < 1; t += 0.02) {
      const next = mix(color, end, t);
      if (worst(next) >= ratio) return next;
    }
    return end;
  }

  // src/variables.ts
  var TEXT = 4.5;
  var SECONDARY = 3;
  function variablesOf(c) {
    const dark = contrast(c.bg, '#000000') < contrast(c.bg, '#ffffff');
    const pick = (d, l) => (dark ? d : l);
    const end = pick('#ffffff', '#000000');
    const surfaceSoft = mix(c.surface, pick(c.text, c.bg), pick(0.02, 0.5));
    const card = mix(c.surface, c.text, pick(0.045, 0.05));
    const strong = mix(c.surface, c.text, 0.09);
    const floor = pick(c.bg, mix(c.bg, c.text, 0.02));
    const grounds = [c.bg, c.surface, surfaceSoft, card, strong, floor];
    const read = (color, ratio = TEXT) => readable(color, grounds, ratio);
    const ink = read(mix(c.text, end, 0.35), 7);
    const text = read(c.text);
    const muted = read(c.muted);
    const soft = read(mix(c.muted, c.bg, 0.15));
    const selected = alpha(c.accent, pick(0.2, 0.13));
    const onSelected = grounds.map(g => over(selected, g));
    const status = color => {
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
    const fill = color => {
      const inks = [c.bg, c.surface, '#ffffff', '#111111'];
      const on =
        inks.find(i => contrast(i, color) >= TEXT) ??
        inks.sort((a, b) => contrast(b, color) - contrast(a, color))[0];
      return {fill: readable(color, [on], TEXT), on};
    };
    const primary = fill(c.accent);
    const press = ({fill: base, on}) =>
      mix(base, contrast(on, '#000000') < 3 ? '#ffffff' : '#000000', 0.12);
    const danger = fill(error.ink);
    const accent1 = fill(c.purple);
    const accent2 = mix(c.surface, c.accent, pick(0.22, 0.14));
    const accent4 = fill(ink);
    const diff = color => ({
      line: alpha(color, pick(0.11, 0.09)),
      word: alpha(color, pick(0.12, 0.09)),
    });
    const insert = diff(c.green);
    const remove2 = diff(c.red);
    const code = [c.bg, c.surface, card];
    const lines = [insert, remove2].flatMap(({line, word}) => {
      const changed = over(line, c.surface);
      return [changed, over(word, changed)];
    });
    const inCode = color => readable(color, [...code, ...lines], TEXT);
    const comment = inCode(mix(c.muted, c.bg, 0.15));
    const ansi = color => readable(color, [c.surface], TEXT);
    const faint = readable(mix(c.surface, c.text, 0.5), [c.surface], SECONDARY);
    const bright = color => ansi(mix(color, end, 0.2));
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
      '--color-diff-delete-line': remove2.line,
      '--color-diff-delete-word': remove2.word,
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
  function sideOf(theme, mode) {
    const side = theme[mode] ?? theme.dark ?? theme.light;
    if (!side) throw new Error(`The theme "${theme.id}" has no colours.`);
    return side;
  }
  var CONTRAST_OWNS = [
    '--color-prose',
    '--color-muted',
    '--color-muted-soft',
    '--color-hairline-soft',
    '--color-hairline',
    '--color-hairline-strong',
    '--color-input-border',
    '--color-focus-ring',
  ];
  var block = (selector, entries) => `${selector} {
${entries.map(([k, v]) => `  ${k}: ${v};`).join('\n')}
}`;
  function cssOf(theme) {
    const sides = ['light', 'dark'].map(mode => {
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

  // src/picker.ts
  var PICKER_CSS = `
.themes-backdrop { position: absolute; inset: 0; pointer-events: auto; }
.themes-picker {
  position: absolute; top: 72px; right: 16px; pointer-events: auto; width: 260px; max-height: calc(100vh - 96px);
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-radius: var(--radius-card); box-shadow: var(--shadow-lg);
  font-family: var(--font-sans); font-size: var(--text-small-size); line-height: var(--text-small-leading);
  -webkit-app-region: no-drag;
}
.themes-title { padding: 10px 12px 4px; color: var(--color-muted); font-size: var(--text-caption-size); }
.themes-list { overflow: auto; padding: 4px; outline: none; }
.themes-option {
  display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: var(--radius-control); cursor: pointer;
}
.themes-option[aria-selected='true'] { background: var(--color-selected); color: var(--color-on-selected); }
.themes-name { flex: 1; }
.themes-kept { color: var(--color-muted); font-size: var(--text-caption-size); }
.themes-dots { display: flex; }
.themes-dot {
  width: 12px; height: 12px; margin-left: -3px; border-radius: 50%; border: 1px solid var(--color-hairline-strong);
}
.themes-hint {
  padding: 6px 12px; border-top: 1px solid var(--color-hairline-soft);
  color: var(--color-muted); font-size: var(--text-caption-size);
}
`;
  var make = (tag, className, text = '') => {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  };
  function openPicker(root, o) {
    const ids = [null, ...o.themes.map(t => t.id)];
    const before = document.activeElement;
    const mode =
      document.documentElement.dataset.colorMode === 'light' ? 'light' : 'dark';
    let at = Math.max(0, ids.indexOf(o.current));
    let open = true;
    let blurred;
    const backdrop = make('div', 'themes-backdrop');
    const dialog = make('div', 'themes-picker');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Themes');
    const list = make('div', 'themes-list');
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Theme');
    list.tabIndex = 0;
    const options = ids.map((id, i) => {
      const theme = o.themes.find(t => t.id === id);
      const row = make('div', 'themes-option');
      row.id = `themes-option-${i}`;
      row.setAttribute('role', 'option');
      row.append(make('span', 'themes-name', theme?.name ?? 'Werk’s own'));
      if (id === o.current) row.append(make('span', 'themes-kept', 'current'));
      if (theme) {
        const dots = make('span', 'themes-dots');
        dots.setAttribute('aria-hidden', 'true');
        const side = sideOf(theme, mode);
        for (const color of [side.bg, side.accent, side.green, side.yellow]) {
          const dot = make('span', 'themes-dot');
          dot.style.background = color;
          dots.append(dot);
        }
        row.append(dots);
      }
      row.addEventListener('mousemove', () => move(i));
      row.addEventListener('click', () => {
        move(i);
        close(true);
      });
      list.append(row);
      return row;
    });
    const mark = () => {
      options.forEach((row, i) =>
        row.setAttribute('aria-selected', String(i === at)),
      );
      list.setAttribute('aria-activedescendant', options[at].id);
      options[at].scrollIntoView({block: 'nearest'});
    };
    function move(to) {
      const next = (to + ids.length) % ids.length;
      if (next === at) return;
      at = next;
      mark();
      o.preview(ids[at]);
    }
    function close(keep2) {
      if (!open) return;
      open = false;
      clearTimeout(blurred);
      const focused = dialog.contains(document.activeElement);
      backdrop.remove();
      dialog.remove();
      if (focused) {
        if (
          before instanceof HTMLElement &&
          before !== document.body &&
          before.isConnected
        )
          before.focus();
        else o.refocus();
      }
      o.done(keep2 ? ids[at] : o.current);
    }
    const KEYS = {
      ArrowDown: () => move(at + 1),
      ArrowUp: () => move(at - 1),
      j: () => move(at + 1),
      k: () => move(at - 1),
      Home: () => move(0),
      End: () => move(ids.length - 1),
      Enter: () => close(true),
      ' ': () => close(true),
      Escape: () => close(false),
      Tab: () => {},
    };
    list.addEventListener('keydown', e => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const act = KEYS[e.key];
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      act();
    });
    list.addEventListener('focusout', () => {
      clearTimeout(blurred);
      blurred = setTimeout(() => {
        if (!dialog.contains(document.activeElement)) close(false);
      }, 300);
    });
    backdrop.addEventListener('mousedown', e => {
      e.preventDefault();
      close(false);
    });
    dialog.addEventListener('mousedown', e => {
      e.preventDefault();
      list.focus();
    });
    dialog.append(
      make('div', 'themes-title', 'Theme'),
      list,
      make('div', 'themes-hint', '↑↓ preview · ↵ keep · esc cancel'),
    );
    root.append(backdrop, dialog);
    mark();
    list.focus();
    return {close};
  }

  // src/themes.ts
  var CHAT = '[data-nav-region="transcript"]';
  var ONE_LIGHT = {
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
  var THEMES = [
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
        property: void 0,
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

  // src/main.ts
  var KEY = 'theme';
  var REPAINT_MS = 120;
  var known = id => THEMES.find(t => t.id === id)?.id ?? null;
  var kept = known(werk.storage.get(KEY));
  var shown = null;
  var remove;
  var picker;
  var repaintTimer;
  function repaint() {
    clearTimeout(repaintTimer);
    dispatchEvent(new StorageEvent('storage', {key: 'rokura:theme'}));
  }
  function show(id) {
    if (id === shown) return false;
    const theme = THEMES.find(t => t.id === id);
    const next = theme && werk.ui.style(cssOf(theme));
    remove?.();
    remove = next;
    shown = id;
    return true;
  }
  function apply(id) {
    if (show(id)) repaint();
  }
  function keep(id) {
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
        picker = void 0;
        clearTimeout(repaintTimer);
        keep(id);
        repaint();
      },
    });
  }
  var keywords = (...names) =>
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
    if (show(null)) repaint();
  });
})();
