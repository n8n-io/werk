// Checks the colours of every theme against WCAG 2.2: 4.5:1 for text, 3:1 for secondary marks and the edges of
// controls. Prints what fails; exits 1 when something does.
//   node --import tsx test/contrast.mjs
import {pathToFileURL} from 'node:url';

import {contrast, over, parse} from '../src/color.ts';
import {THEMES} from '../src/themes.ts';
import {sideOf, variablesOf} from '../src/variables.ts';

const PAGE = [
  'canvas',
  'surface',
  'surface-soft',
  'surface-card',
  'surface-strong',
  'floor',
];

/** [what, ground, least ratio]; names without their `--color-`; `a+b` is the see-through `a` on `b`. */
function pairs() {
  const list = [];

  const add = (fgs, grounds, ratio) => {
    for (const fg of fgs) for (const bg of grounds) list.push([fg, bg, ratio]);
  };

  const text = ['ink', 'body-strong', 'body', 'prose', 'muted', 'muted-soft'];
  const inks = ['attention', 'success', 'info', 'warning', 'error'].map(
    n => `${n}-ink`,
  );

  add([...text, ...inks], PAGE, 4.5);
  add(
    ['on-selected', 'on-selected-muted'],
    PAGE.map(g => `selected+${g}`),
    4.5,
  );

  for (const n of ['success', 'info', 'warning', 'error'])
    add(
      [`${n}-ink`],
      ['canvas', 'surface', 'surface-card'].map(g => `${n}-soft+${g}`),
      4.5,
    );

  add(['on-primary'], ['primary', 'primary-active'], 4.5);
  add(['on-danger'], ['danger', 'danger-active'], 4.5);
  add(['on-attention'], ['attention'], 4.5);
  for (const n of [1, 2, 3, 4]) add([`on-accent-${n}`], [`accent-${n}`], 4.5);

  const syntax = [
    'comment',
    'keyword',
    'string',
    'function',
    'number',
    'property',
    'punctuation',
  ].map(n => `--syntax-${n}`);

  const code = [
    'canvas',
    'code-bg',
    'code-hunk',
    'diff-insert-line+code-bg',
    'diff-delete-line+code-bg',
  ];

  // A changed word is marked on top of its changed line.
  const words = ['insert', 'delete'].map(
    n => `diff-${n}-word+diff-${n}-line+code-bg`,
  );

  add(syntax, code, 4.5);
  add([...syntax, 'body-strong'], words, 4.5);
  add(['diff-insert-ink'], ['code-bg', 'diff-insert-line+code-bg'], 4.5);
  add(['diff-delete-ink'], ['code-bg', 'diff-delete-line+code-bg'], 4.5);
  add(['body-strong'], ['selection+code-bg'], 4.5);
  add(['code-gutter'], ['code-bg'], 3);

  // The terminal draws on the code background.
  const ansi = ['yellow', 'blue', 'magenta', 'cyan'];
  add(
    [...ansi, ...[...ansi, 'red', 'green'].map(n => `bright-${n}`)].map(
      n => `--ansi-${n}`,
    ),
    ['code-bg'],
    4.5,
  );

  add(['--ansi-bright-white'], ['code-bg'], 4.5);
  add(['--ansi-black', '--ansi-white', '--ansi-bright-black'], ['code-bg'], 3);

  add(['input-border'], ['canvas', 'surface'], 3);
  add(['focus-ring'], ['canvas', 'surface', 'surface-soft'], 3);
  add(['unread', 'link-underline'], ['canvas', 'surface'], 3);

  return list;
}

/** Drawn faint on purpose, as in Werk's own theme: dividers and the edge of a secondary button, which has its label. */
const FAINT = [
  ['hairline-soft', 'surface', 3],
  ['hairline', 'surface', 3],
  ['hairline-strong', 'surface', 3],
];

/** The ratio of a pair in the variables of one side. */
export function ratioOf(vars, fg, bg) {
  const value = name => {
    const v = vars[name.startsWith('--') ? name : `--color-${name}`];
    if (v === undefined) throw new Error(`No variable for ${name}.`);
    const ref = /^var\((--[\w-]+)\)$/.exec(v);

    return ref ? value(ref[1]) : v;
  };

  // From the bottom up.
  const [base, ...layers] = bg.split('+').reverse();
  const ground = layers.reduce(
    (below, top) => over(value(top), below),
    value(base),
  );

  const color = value(fg);
  const solid = parse(color)[3] < 1 ? over(color, ground) : color;

  return contrast(solid, ground);
}

export function report(themes = THEMES) {
  return themes.flatMap(theme =>
    ['light', 'dark'].map(mode => {
      const vars = variablesOf(sideOf(theme, mode));
      const check = list =>
        list
          .map(([fg, bg, min]) => ({fg, bg, min, ratio: ratioOf(vars, fg, bg)}))
          .filter(p => p.ratio < p.min);

      return {
        theme: theme.id,
        mode,
        checked: pairs().length,
        failures: check(pairs()),
        faint: check(FAINT),
      };
    }),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  let failed = 0;

  for (const r of report()) {
    failed += r.failures.length;
    console.log(
      `${r.theme} ${r.mode}: ${r.failures.length} of ${r.checked} pairs fail; faint on purpose: ${r.faint
        .map(f => `${f.fg} ${f.ratio.toFixed(2)}`)
        .join(', ')}`,
    );

    for (const f of r.failures)
      console.log(`  ${f.fg} on ${f.bg}: ${f.ratio.toFixed(2)} < ${f.min}`);
  }

  process.exitCode = failed ? 1 : 0;
}
