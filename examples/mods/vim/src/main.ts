// The entry: the mode label, the menu, the hint labels and the search field over the page, and when Vim keys are on.

import type {WerkWindow} from '../../../../packages/protocol/src/host-api/window-mods.ts';
import {type Config, configOf, type Plugin, settingsOf} from './config.ts';
import {startVim, type VimState} from './engine.ts';
import {CSS_TEXT} from './style.ts';

declare const werk: WerkWindow;

/** On the page's root while Werk's own Vim-style navigation is on. */
const BUILT_IN = 'data-vim-navigation';
const BUILT_IN_SAYS =
  'Vim mod is off: Werk’s own Vim-style navigation is on (Settings → Editor).';

const element = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text = '',
): HTMLElementTagNameMap[K] =>
  Object.assign(document.createElement(tag), {className, textContent: text});

/** The mods that bring keys: each says so on its own root, which goes with the mod (README.md, "Plugins"). */
const plugins = (): Plugin[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      'body > [data-werk-mod][data-vim-keys]',
    ),
  ]
    .map(({dataset}) => ({
      id: dataset.werkMod ?? '',
      keys: dataset.vimKeys ?? '',
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

let plugged = plugins();

/** What the user set in Settings → Mods → Vim, and what the plugins bring. */
function readConfig(): Config {
  const {raw, problems} = settingsOf(key => werk.settings.get(key));
  const read = configOf(raw, /Mac/.test(navigator.platform), plugged);

  return {...read, problems: [...problems, ...read.problems]};
}

let config = readConfig();
let last: VimState | undefined;
werk.ui.style(CSS_TEXT);
const ui = element('div', 'vim-mod-ui');
const bar = element('div', 'vim-mod-bar');
const layer = element('div', 'vim-mod-layer');
let engine: ReturnType<typeof startVim> | undefined;
let notice: ReturnType<typeof setTimeout> | undefined;
let input: HTMLInputElement | undefined;

const root = () => {
  const at = werk.ui.root();
  if (ui.parentElement !== at) at.append(ui);

  return at;
};

function say(text: string): void {
  root();
  const label = element('span', 'vim-mod-note', text);
  layer.replaceChildren();
  bar.replaceChildren(label);
  clearTimeout(notice);
  notice = setTimeout(() => label.remove(), 6000);
}

function searchField(): HTMLInputElement {
  const field = element('input', 'vim-mod-search');
  field.type = 'text';
  field.placeholder = 'Search';
  field.setAttribute('aria-label', 'Vim search');
  field.spellcheck = false;
  field.addEventListener('input', () => engine?.searchPreview(field.value));
  field.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    event.preventDefault();
    const typed = event.key === 'Enter' ? field.value : null;
    input = undefined;
    field.remove();
    engine?.searchDone(typed);
  });

  field.addEventListener('blur', () => {
    if (input !== field) return;
    input = undefined;
    field.remove();
    engine?.searchDone(null);
  });

  return field;
}

function draw(state: VimState): void {
  last = state;
  root();
  const {mode, pending, note, hints, links, searching} = state;
  const parts: HTMLElement[] = [];
  if (note) parts.push(element('span', 'vim-mod-note', note));
  if (pending) parts.push(element('span', 'vim-mod-pending', pending));
  const label = element('span', `vim-mod-mode vim-mod-${mode}`, mode);
  label.setAttribute('role', 'status');
  parts.push(label);

  if (config.problems.length > 0) {
    const wrong = element('span', 'vim-mod-problem', config.problems[0]);
    parts.unshift(wrong);
  }

  bar.replaceChildren(...parts);

  const over: HTMLElement[] = [];

  if (hints.length > 0) {
    const list = element('ul', 'vim-mod-menu');

    for (const {key, label: name, action} of hints) {
      const row = element('li', '');
      row.append(
        element('kbd', '', key),
        element('span', '', action === undefined ? `+${name}` : name || action),
      );

      list.append(row);
    }

    over.push(list);
  }

  for (const {label: keys, left, top} of links) {
    const tag = element('span', 'vim-mod-link', keys);
    tag.style.left = `${left}px`;
    tag.style.top = `${top}px`;
    over.push(tag);
  }

  layer.replaceChildren(...over);

  if (searching && input === undefined) {
    input = searchField();
    ui.append(input);
    input.focus();
  }
}

function start(): void {
  if (engine) return;
  clearTimeout(notice);
  ui.append(layer, bar);
  engine = startVim({
    config: () => config,
    capture: handler => werk.keys.capture(handler),
    run: id => werk.commands.run(id),
    insert: text => werk.composer.insert(text),
    focusComposer: () => werk.focus.set('composer'),
    root,
    changed: draw,
  });
}

function stop(): void {
  engine?.stop();
  engine = undefined;
  input?.remove();
  input = undefined;
  layer.replaceChildren();
  bar.replaceChildren();
}

/** Starts or stops to match what the user chose and whether the app's own navigation is on. */
function apply(): void {
  root();
  const builtIn = document.documentElement.hasAttribute(BUILT_IN);
  const wanted = werk.storage.get<boolean>('off') !== true && !builtIn;
  if (wanted) return start();
  stop();
  ui.append(layer, bar);
  if (builtIn) say(BUILT_IN_SAYS);
}

const watcher = new MutationObserver(apply);
watcher.observe(document.documentElement, {
  attributes: true,
  attributeFilter: [BUILT_IN],
});

const reread = () => {
  config = readConfig();
  if (engine && last) draw(last);
};

werk.settings.onChange(reread);

// Plugins come and go while Vim runs. The app adds to the body too, so only a change of theirs is read.
const watching = new MutationObserver(() => {
  const now = plugins();
  if (JSON.stringify(now) === JSON.stringify(plugged)) return;
  plugged = now;
  reread();
});

watching.observe(document.body, {childList: true});
werk.onStop(() => watching.disconnect());

werk.commands.register({
  id: 'toggle',
  title: 'Vim: turn keys on or off',
  keywords: 'vim mod keyboard normal mode',
  run: () => {
    werk.storage.set('off', werk.storage.get<boolean>('off') !== true);
    apply();
    if (werk.storage.get<boolean>('off') === true) say('Vim keys are off');
  },
});

werk.onStop(() => {
  watcher.disconnect();
  clearTimeout(notice);
  stop();
  ui.remove();
});

apply();
