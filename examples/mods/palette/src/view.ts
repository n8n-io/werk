/** The palette on the page. It exists only while open. */
import type {WerkWindow} from '../../../../packages/protocol/src/host-api/window-mods';
import {icon} from './icons';
import {
  type Item,
  type Scope,
  SCOPES,
  sections,
  type Source,
  type Thread,
  type Workspace,
} from './items';
import {
  keyLabel,
  marks,
  MAX_ALIAS,
  normalize,
  type Prefs,
  readPrefs,
  recordUse,
  setAlias,
  toggleHidden,
  togglePin,
} from './rank';

const TOAST_MS = 4000;
/** Files are looked for once typing rests this long. */
const REST_MS = 60;

/** Another dialog of the app's that is open, not one that is on its way out. */
const APP_DIALOG =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"], [data-slot="dialog-content"]';

/** The sidebar's row of the thread on screen. Not promised to mods: without it, no thread counts as the current one. */
const ROW = '[data-chrome=sidebar] [data-archive-row]';

interface Everything {
  threads: Thread[];
  workspaces: Workspace[];
}

interface Open {
  /** What is searched for now. */
  typed(): string;
  /** Takes it off the page; with `restore`, the keyboard goes back to where it was. */
  close(restore: boolean): void;
  /** Threads came in while it was open. */
  refresh(): void;
}

export interface Palette {
  /** Opens it. False when the app's own should open instead. */
  open(): boolean;
  isOpen(): boolean;
  close(): void;
  /** Gives way to Werk's own, with what was typed. */
  toWerk(): void;
  /** Closes it and removes its toast. */
  stop(): void;
}

/** Something that can be done with the selected row, besides opening it. */
interface Action {
  /** With ⌥. */
  key: string;
  name: string;
  run(): void;
}

const isAppDialog = (el: Element) =>
  !el.closest('[data-werk-mod], [data-closed], [data-ending-style], [inert]');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;

  return node;
}

function ago(time: number): string {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / 60 / 24)}d`;

  return new Date(time).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

/** `⇧⌘F` as one key each; `Ctrl+Shift+F` as its words. */
function keys(shortcut: string): HTMLElement {
  const node = el('span', 'myp-keys');
  const each = shortcut.includes('+')
    ? shortcut.split('+').filter(Boolean)
    : (shortcut.match(/[⌃⌥⇧⌘]|[^⌃⌥⇧⌘]+/g) ?? []);

  node.append(...each.map(key => el('kbd', 'myp-key', key)));

  return node;
}

function titled(title: string, query: string): HTMLElement {
  const node = el('span', 'myp-title');
  let from = 0;

  for (const [start, end] of marks(query, title)) {
    node.append(
      title.slice(from, start),
      el('mark', '', title.slice(start, end)),
    );

    from = end;
  }

  node.append(title.slice(from));

  return node;
}

/** What Enter does with a row. */
function verb(item: Item | undefined): string {
  if (!item) return '';
  if (item.kind === 'command')
    return item.command.unavailable
      ? ''
      : item.command.opensList
        ? 'Open'
        : 'Run';
  if (item.kind === 'draft') return 'Start writing';
  if (item.kind === 'more') return 'Show';

  return item.kind === 'file' ? 'Open' : 'Go there';
}

export function createPalette(werk: WerkWindow): Palette {
  let current: Open | null = null;
  /** Something failed while it was open: the next press gets the app's own. */
  let broken = false;
  let toast: HTMLElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  /** As last asked for: it's there at once when the palette opens, and brought up to date then. */
  let everything: Everything = {threads: [], workspaces: []};

  const update = () =>
    werk.host.call<Everything>('everything').then(
      now => {
        everything = now;
        current?.refresh();
      },
      // Then it lists commands only, or the threads it knew.
      () => {},
    );

  void update();

  /**
   * Takes a part off the page, and the mod's layer with it once that is empty. The layer then comes back as a new
   * child of the body on the next use, which is what a browser tab's page, drawn above everything, watches for to
   * get out of a dialog's way.
   */
  const takeOff = (part: HTMLElement) => {
    const layer = part.parentElement;
    part.remove();
    if (layer && !layer.childElementCount) layer.remove();
  };

  const hideToast = () => {
    clearTimeout(toastTimer);
    if (toast) takeOff(toast);
    toast = null;
  };

  const showToast = (text: string) => {
    hideToast();
    toast = el('div', 'myp-toast', text);
    toast.setAttribute('role', 'alert');
    werk.ui.root().append(toast);
    toastTimer = setTimeout(hideToast, TOAST_MS);
  };

  const save = (prefs: Prefs) => {
    for (const [key, value] of Object.entries(prefs))
      werk.storage.set(key, value);
  };

  const toWerk = () => {
    const typed = current?.typed() ?? '';
    // The keyboard goes back first, so Werk's palette returns it there too.
    current?.close(true);
    werk.palette.open(typed);
  };

  const currentThread = () =>
    [...document.querySelectorAll(ROW)]
      .find(row => row.querySelector('[data-active]'))
      ?.getAttribute('data-archive-row') ?? undefined;

  function build(): Open {
    // Asked before the palette takes the keyboard, as some answers depend on where it is.
    const commands = werk.commands.list();
    let prefs = readPrefs(key => werk.storage.get(key));
    const back = werk.focus.save();
    const wasWriting =
      document.activeElement?.matches('textarea, [contenteditable=true]') ??
      false;

    const thread = currentThread();
    const mac = navigator.platform.startsWith('Mac');

    let scope: Scope = 'all';
    let files: string[] = [];
    /** What `files` were found for; null while they're looked for. */
    let filesFor: string | null = null;
    let filesTimer: ReturnType<typeof setTimeout> | undefined;
    let showHidden = false;
    /** The command being given an alias. */
    let aliasing: Extract<Item, {kind: 'command'}> | null = null;
    let typed = '';
    let items: Item[] = [];
    let selected = 0;
    /** Whether the user chose the row; if not, the first one stays selected as the list changes. */
    let chosen = false;
    /** Enter was pressed while files were looked for: the first row is run once they're there. */
    let enterWaits = false;
    let menu: {node: HTMLElement; actions: Action[]; at: number} | null = null;

    const scrim = el('div', 'myp-scrim');
    const box = el('div', 'myp-box');
    box.classList.toggle('myp-compact', werk.settings.get('compact') === true);
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'My palette');
    // The app's mark for "a command palette": its own doesn't take this one for the place to return the keyboard to.
    box.setAttribute('data-command-palette', '');

    const head = el('div', 'myp-head');
    const prompt = el('span', 'myp-prompt');
    prompt.hidden = true;
    const input = el('input', 'myp-input');
    input.type = 'text';
    input.spellcheck = false;
    input.autocomplete = 'off';

    const tabs = el('div', 'myp-tabs');
    tabs.setAttribute('role', 'group');
    tabs.setAttribute('aria-label', 'Search in');

    const list = el('div', 'myp-list');
    list.id = 'myp-list';
    list.tabIndex = -1;
    list.setAttribute('aria-label', 'Results');

    const status = el('div', 'myp-status');
    status.setAttribute('role', 'status');
    const foot = el('div', 'myp-foot');

    head.append(icon('search'), prompt, input);
    box.append(head, tabs, list, status, foot);
    scrim.append(box);

    // Keeps the keyboard in the input, wherever in the box is clicked.
    box.addEventListener('mousedown', e => {
      if (e.target !== input) e.preventDefault();
    });

    const hint = (key: string, what: string, press?: () => void) => {
      const node = el('span', press ? 'myp-hint myp-press' : 'myp-hint');
      node.append(keys(keyLabel(key, mac)), what);
      if (press) node.addEventListener('click', safely(press));

      return node;
    };

    const drawFoot = () => {
      const item = items[selected];
      const does = verb(item);
      foot.replaceChildren(
        ...(aliasing
          ? [hint('↵', 'Save'), hint('esc', 'Cancel')]
          : [
              ...(does ? [hint('↵', does)] : []),
              ...(item && actionsOf(item).length
                ? [hint('⌥↵', 'Actions', toggleMenu)]
                : []),
              hint('tab', 'Narrow', () => nextScope(1)),
              el('span', 'myp-gap'),
              hint('⌘K', 'Werk’s palette', toWerk),
            ]),
      );
    };

    const drawTabs = () =>
      tabs.replaceChildren(
        ...SCOPES.map(({id, name, sign}) => {
          const tab = el('span', 'myp-tab', name);
          tab.setAttribute('role', 'button');
          tab.setAttribute('aria-pressed', String(id === scope));

          if (sign) {
            const mark = el('span', 'myp-sign', sign);
            mark.setAttribute('aria-hidden', 'true');
            tab.append(mark);
          }

          tab.addEventListener(
            'click',
            safely(() => setScope(id)),
          );

          return tab;
        }),
      );

    const select = (i: number) => {
      const options = list.querySelectorAll('[role="option"]');
      options[selected]?.setAttribute('aria-selected', 'false');
      selected = Math.max(0, Math.min(i, items.length - 1));
      const option = options[selected];
      drawFoot();

      if (!option) {
        input.removeAttribute('aria-activedescendant');

        return;
      }

      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
      // The first row brings its section's heading with it.
      if (selected === 0) list.scrollTop = 0;
      else option.scrollIntoView({block: 'nearest'});
    };

    const choose = (i: number) => {
      chosen = true;
      enterWaits = false;
      select(i);
    };

    const row = (item: Item, i: number, section: string) => {
      const node = el('div', 'myp-row');
      node.id = `myp-option-${i}`;
      node.setAttribute('role', 'option');
      node.setAttribute('aria-selected', 'false');
      node.append(
        icon(item.icon),
        titled(
          item.title,
          item.kind === 'draft' || item.kind === 'more' ? '' : input.value,
        ),
      );

      if (item.detail) node.append(el('span', 'myp-detail', item.detail));
      node.append(el('span', 'myp-gap'));

      if (section !== 'Pinned' && prefs.pinned.includes(item.id)) {
        const pin = icon('pin');
        pin.classList.add('myp-pin');
        node.append(pin, el('span', 'myp-hidden-text', 'pinned'));
      }

      if (item.kind === 'command') {
        const {command, alias} = item;

        if (alias) {
          const chip = el('span', 'myp-alias', alias);
          chip.prepend(el('span', 'myp-hidden-text', 'alias '));
          node.append(chip);
        }

        if (command.unavailable) {
          node.setAttribute('aria-disabled', 'true');
          node.append(el('span', 'myp-note', command.unavailable));
        } else if (command.shortcut) node.append(keys(command.shortcut));

        if (command.opensList && !command.unavailable) {
          const chevron = el('span', 'myp-note', '›');
          chevron.setAttribute('aria-hidden', 'true');
          node.append(chevron);
        }
      } else if (item.kind === 'thread') {
        const {waiting, running, updatedAt, id} = item.thread;
        if (waiting)
          node.append(el('span', 'myp-state myp-waiting', 'Waiting for you'));
        else if (running) node.append(el('span', 'myp-state', 'Running'));
        else
          node.append(
            el(
              'span',
              'myp-note',
              id === thread ? 'You’re here' : ago(updatedAt),
            ),
          );
      }

      // Rows that move under a pointer lying still aren't pointed at.
      node.addEventListener('mousemove', e => {
        if (!e.movementX && !e.movementY) return;
        if (selected !== i && !aliasing && !menu) choose(i);
      });

      node.addEventListener(
        'click',
        safely(() => {
          if (aliasing) return;
          closeMenu();
          choose(i);
          run();
        }),
      );

      return node;
    };

    const nothing = () => {
      const node = el('div', 'myp-empty');
      const looking =
        filesFor !== input.value && (scope === 'files' || scope === 'all');

      if (scope === 'files' && !thread)
        node.append(
          el('strong', '', 'No thread is open'),
          'Go to one to open its files.',
        );
      else if (looking) node.append('Looking…');
      else if (scope === 'files' && !input.value.trim())
        node.append(
          el('strong', '', 'No changed files'),
          'Type to find any file.',
        );
      else {
        const count = commands.filter(c => prefs.hidden.includes(c.id)).length;
        node.append(
          el('strong', '', 'Nothing found'),
          count && !showHidden && scope !== 'threads' && scope !== 'files'
            ? `${count} hidden: ${keyLabel('⌥S', mac)} shows them.`
            : scope === 'all'
              ? 'Try fewer letters.'
              : `${keyLabel('⌫', mac)} in the empty field searches everything.`,
        );
      }

      return node;
    };

    /** Files known already that still fit, until those for what's typed now are there. */
    const filesNow = () => {
      if (filesFor === input.value) return files;
      const terms = normalize(input.value).split(' ').filter(Boolean);

      return terms.length
        ? files.filter(f => terms.every(t => f.toLowerCase().includes(t)))
        : [];
    };

    /** Whether files for what's typed now are still to come. */
    const filesToCome = () =>
      thread !== undefined &&
      filesFor !== input.value &&
      (scope === 'files' || (scope === 'all' && input.value.trim().length > 1));

    /** Draws the list. What the user chose stays selected, by `keep` or where it was. */
    const render = (keep?: string, at = 0) => {
      const source: Source = {
        commands,
        ...everything,
        files: filesNow(),
        ...(thread ? {current: thread} : {}),
      };

      const shown = sections(source, prefs, {
        scope,
        query: input.value,
        showHidden,
      });

      items = shown.flatMap(s => s.items);
      let i = 0;

      list.replaceChildren(
        ...(items.length
          ? shown.map(section => {
              const group = el('div', '');
              group.setAttribute('role', 'group');
              group.setAttribute('aria-label', section.name);
              const heading = el('div', 'myp-section', section.name);
              heading.setAttribute('aria-hidden', 'true');
              group.append(
                heading,
                ...section.items.map(item => row(item, i++, section.name)),
              );

              return group;
            })
          : [nothing()]),
      );

      list.setAttribute('role', items.length ? 'listbox' : 'status');
      input.setAttribute('aria-expanded', String(items.length > 0));
      const kept = keep ? items.findIndex(item => item.id === keep) : -1;
      selected = 0;
      select(kept >= 0 ? kept : at);

      // Files would go above a new thread, so it isn't what Enter does until there turn out to be none.
      if (!chosen && items[0]?.kind === 'draft' && filesToCome()) {
        list
          .querySelector('[aria-selected="true"]')
          ?.setAttribute('aria-selected', 'false');

        input.removeAttribute('aria-activedescendant');
        selected = -1;
        drawFoot();
      }
    };

    /** Draws again without moving the user: something came in. */
    const redraw = () => {
      if (aliasing) return;
      const top = list.scrollTop;
      const item = items[selected];
      // With something typed, what Enter does stays the same too, but for a file when a better one is found.
      const stays = chosen || (input.value.trim() && item?.kind !== 'file');
      render(stays ? item?.id : undefined, chosen ? selected : 0);
      list.scrollTop = top;
    };

    const findFiles = () => {
      clearTimeout(filesTimer);
      if (!thread || scope === 'threads' || scope === 'commands') return;
      const query = input.value;
      // Changed files are for their own list; one letter fits nearly every file.
      if (scope === 'all' && query.trim().length < 2) return;
      if (filesFor === query) return;

      filesTimer = setTimeout(
        () => {
          const found = (paths: string[]) => {
            if (!onPage || query !== input.value || aliasing) return;
            files = paths;
            filesFor = query;
            redraw();
            if (!enterWaits) return;
            enterWaits = false;
            status.textContent = '';
            run();
          };

          werk.host
            .call<string[]>('files', {thread, query})
            .then(found, () => found([]));
        },
        query ? REST_MS : 0,
      );
    };

    const search = () => {
      chosen = false;
      enterWaits = false;
      status.textContent = '';
      closeMenu();
      render();
      findFiles();
    };

    const searching = () => {
      const {hint: placeholder = ''} = SCOPES.find(s => s.id === scope) ?? {};
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-label', placeholder.replace('…', ''));
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-controls', list.id);
      input.placeholder = placeholder;
      input.removeAttribute('maxlength');
      prompt.hidden = true;
    };

    const setScope = (next: Scope) => {
      if (aliasing) return;
      scope = next;
      filesFor = null;
      searching();
      drawTabs();
      search();
    };

    const nextScope = (by: number) => {
      const at = SCOPES.findIndex(s => s.id === scope);
      setScope(SCOPES[(at + by + SCOPES.length) % SCOPES.length]?.id ?? 'all');
    };

    /** Turns the input into the alias of the selected command. */
    const startAlias = (item: Extract<Item, {kind: 'command'}>) => {
      aliasing = item;
      typed = input.value;
      input.setAttribute('role', 'textbox');
      input.setAttribute('aria-label', `Alias for ${item.title}`);
      input.removeAttribute('aria-activedescendant');
      input.removeAttribute('aria-expanded');
      input.removeAttribute('aria-controls');
      input.removeAttribute('aria-autocomplete');
      input.maxLength = MAX_ALIAS;
      input.placeholder = 'A short name; empty removes it';
      input.value = item.alias ?? '';
      input.select();
      prompt.textContent = `Alias for “${item.title}”`;
      prompt.hidden = false;
      status.textContent = '';
      drawFoot();
    };

    const endAlias = (keepIt: boolean) => {
      if (!aliasing) return;
      const {id, title} = aliasing;

      if (keepIt) {
        prefs = setAlias(prefs, id, input.value);
        save(prefs);
      }

      const alias = prefs.aliases[id];
      aliasing = null;
      // Back to what was searched.
      input.value = typed;
      searching();
      render(id);
      // Those found meanwhile were left out.
      findFiles();
      if (keepIt)
        status.textContent = alias
          ? `“${title}” is now “${alias}”.`
          : `“${title}” has no alias.`;
    };

    const actionsOf = (item: Item): Action[] => {
      const changed = (next: Prefs, said: string) => {
        prefs = next;
        save(prefs);
        chosen = true;
        render(item.id, selected);
        status.textContent = said;
      };

      const out: Action[] = [];

      if (item.kind === 'command' || item.kind === 'thread') {
        const isPinned = prefs.pinned.includes(item.id);
        out.push({
          key: 'P',
          name: isPinned ? 'Unpin' : 'Pin to the top',
          run: () =>
            changed(
              togglePin(prefs, item.id),
              `“${item.title}” is ${isPinned ? 'no longer pinned' : 'pinned'}.`,
            ),
        });
      }

      if (item.kind === 'command') {
        const isHidden = prefs.hidden.includes(item.id);
        out.push(
          {
            key: 'A',
            name: item.alias ? 'Change its alias' : 'Give it an alias',
            run: () => startAlias(item),
          },
          {
            key: 'H',
            name: isHidden ? 'Show it again' : 'Hide it',
            run: () =>
              changed(
                toggleHidden(prefs, item.id),
                isHidden
                  ? `“${item.title}” is back.`
                  : `“${item.title}” is hidden. ${keyLabel('⌥S', mac)} shows hidden ones.`,
              ),
          },
        );
      }

      if (item.kind === 'file')
        out.push({
          key: 'I',
          name: 'Write its path in the message',
          run: () => {
            close(true);
            if (!werk.composer.insert(`\`${item.path}\` `))
              showToast('There’s no message box here.');
          },
        });

      if (prefs.hidden.length && (scope === 'all' || scope === 'commands'))
        out.push({
          key: 'S',
          name: showHidden
            ? 'Leave out hidden commands'
            : 'Show hidden commands',
          run: () => {
            showHidden = !showHidden;
            render(item.id, selected);
          },
        });

      return out;
    };

    const closeMenu = () => {
      menu?.node.remove();
      menu = null;
      if (items.length)
        input.setAttribute('aria-activedescendant', `myp-option-${selected}`);
    };

    const pointMenu = (at: number) => {
      if (!menu) return;
      const {node, actions} = menu;
      menu.at = (at + actions.length) % actions.length;
      [...node.children].forEach((each, i) =>
        each.setAttribute('aria-selected', String(i === menu?.at)),
      );

      input.setAttribute('aria-activedescendant', `myp-action-${menu.at}`);
    };

    const toggleMenu = () => {
      if (menu) return closeMenu();
      const item = items[selected];
      const actions = item ? actionsOf(item) : [];
      if (!actions.length) return;
      const node = el('div', 'myp-menu');
      node.setAttribute('role', 'listbox');
      node.setAttribute('aria-label', 'Actions');
      node.append(
        ...actions.map((action, i) => {
          const each = el('div', 'myp-row');
          each.id = `myp-action-${i}`;
          each.setAttribute('role', 'option');
          each.append(
            el('span', 'myp-title', action.name),
            el('span', 'myp-gap'),
            keys(keyLabel(`⌥${action.key}`, mac)),
          );

          each.addEventListener('mousemove', () => pointMenu(i));
          each.addEventListener(
            'click',
            safely(() => {
              closeMenu();
              action.run();
            }),
          );

          return each;
        }),
      );

      box.append(node);
      menu = {node, actions, at: 0};
      pointMenu(0);
    };

    /** Has the mod's `host.ts` do something in the window. */
    const ask = (method: string, payload: unknown, then?: () => void) => {
      werk.host
        .call(method, payload)
        .then(then, (err: unknown) =>
          showToast(err instanceof Error ? err.message : String(err)),
        );
    };

    const run = () => {
      const item = items[selected];

      if (!chosen && filesToCome() && (!item || item.kind === 'file')) {
        enterWaits = true;
        status.textContent = 'Looking for files…';

        return;
      }

      if (!item) return;

      if (item.kind === 'more') return setScope(item.scope);

      if (item.kind === 'command' && item.command.unavailable) {
        status.textContent = `${item.title}: ${item.command.unavailable}`;

        return;
      }

      // First the keyboard goes back, so the command acts where the user was and may move it from there.
      close(true);

      if (item.kind === 'command') {
        const result = werk.commands.run(item.id);
        if (result.ok)
          save(
            recordUse(
              readPrefs(k => werk.storage.get(k)),
              item.id,
              Date.now(),
            ),
          );
        else showToast(result.reason);
      } else if (item.kind === 'file') ask('openFile', {path: item.path});
      else if (item.kind === 'draft')
        ask('draft', {prompt: item.prompt, thread});
      else if (item.thread.id !== thread)
        ask('openThread', {id: item.thread.id}, () =>
          setTimeout(() => {
            // The box or text the keyboard was in went with the old thread: on to the same place in this one.
            if (current || document.activeElement !== document.body) return;
            werk.focus.set(wasWriting ? 'composer' : 'transcript');
          }, 150),
        );
    };

    const onMenuKey = (e: KeyboardEvent): boolean => {
      if (!menu) return false;
      const {actions, at} = menu;
      const down =
        e.key === 'ArrowDown' ||
        (e.ctrlKey && (e.key === 'n' || e.key === 'j'));

      const up =
        e.key === 'ArrowUp' || (e.ctrlKey && (e.key === 'p' || e.key === 'k'));

      if (down) pointMenu(at + 1);
      else if (up) pointMenu(at - 1);
      else if (e.key === 'Escape') closeMenu();
      else if (e.key === 'Enter') {
        if (e.repeat) return true;
        closeMenu();
        if (!e.altKey) actions[at]?.run();
      } else return false;

      return true;
    };

    const onAltKey = (e: KeyboardEvent): boolean => {
      if (e.key === 'Enter') {
        toggleMenu();

        return true;
      }

      // By the key itself, as Option makes other letters of them.
      const item = items[selected];
      const action = item
        ? actionsOf(item).find(a => e.code === `Key${a.key}`)
        : undefined;

      if (action) {
        closeMenu();
        action.run();
      } else if (e.code === 'KeyS' && !item && prefs.hidden.length) {
        showHidden = !showHidden;
        render();
      } else return false;

      return true;
    };

    const onListKey = (e: KeyboardEvent): boolean => {
      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;

      const step = (by: number) => {
        if (items.length) choose((selected + by + items.length) % items.length);
      };

      if (e.altKey && !e.ctrlKey && !e.metaKey) return onAltKey(e);

      if (e.key === 'ArrowDown' || (ctrl && (e.key === 'n' || e.key === 'j')))
        step(1);
      else if (
        e.key === 'ArrowUp' ||
        (ctrl && (e.key === 'p' || e.key === 'k'))
      )
        step(-1);
      else if (e.key === 'PageDown') choose(selected + 10);
      else if (e.key === 'PageUp') choose(selected - 10);
      else if (e.key === 'Enter') {
        if (!e.repeat) run();
      } else if (e.key === 'Tab') nextScope(e.shiftKey ? -1 : 1);
      else if (
        plain &&
        !input.value &&
        e.key === 'Backspace' &&
        scope !== 'all'
      )
        setScope('all');
      else return false;

      return true;
    };

    const onKey = (e: KeyboardEvent) => {
      // Nothing typed here is for the rest of the app.
      e.stopPropagation();
      if (e.isComposing) return;
      let taken = true;

      if (aliasing) {
        if (e.key === 'Escape') endAlias(false);
        else if (e.key === 'Enter') {
          if (!e.repeat) endAlias(true);
        } else taken = e.key === 'Tab';
      } else if (onMenuKey(e)) taken = true;
      else if (e.key === 'Escape') close(true);
      else taken = onListKey(e);

      if (taken) e.preventDefault();
    };

    /** For what an event runs: a failure closes it, and the app's own palette opens from then on. */
    function safely<E>(fn: (e: E) => void) {
      return (e: E) => {
        try {
          fn(e);
        } catch (err) {
          broken = true;
          close(true);
          showToast('My palette failed. Press again for Werk’s own.');
          throw err;
        }
      };
    }

    box.addEventListener('keydown', safely(onKey));
    input.addEventListener(
      'input',
      safely(() => {
        if (aliasing) return;
        const sign = SCOPES.find(s => s.sign && s.sign === input.value[0]);

        // `@`, `/` or `>` first says where to look.
        if (sign && scope === 'all') {
          input.value = input.value.slice(1);
          setScope(sign.id);
        } else search();
      }),
    );

    scrim.addEventListener('mousedown', e => {
      if (e.target !== scrim) return;
      e.preventDefault();
      close(true);
    });

    // The app moved the keyboard or opened something of its own (quick open, a dialog): it goes first.
    const onFocus = (e: FocusEvent) => {
      if (e.target instanceof Node && !scrim.contains(e.target)) close(false);
    };

    const watcher = new MutationObserver(records => {
      for (const record of records)
        for (const node of record.addedNodes) {
          if (!(node instanceof Element) || scrim.contains(node)) continue;
          const dialog = node.matches(APP_DIALOG)
            ? node
            : node.querySelector(APP_DIALOG);

          if (dialog && isAppDialog(dialog)) return close(false);
        }
    });

    let onPage = true;

    const teardown = () => {
      if (!onPage) return false;
      onPage = false;
      clearTimeout(filesTimer);
      document.removeEventListener('focusin', onFocus, true);
      watcher.disconnect();
      takeOff(scrim);
      current = null;

      return true;
    };

    const close = (restore: boolean) => {
      if (teardown() && restore) back();
    };

    try {
      searching();
      drawTabs();
      render();
      hideToast();
      werk.ui.root().append(scrim);
      input.focus({preventScroll: true});
    } catch (err) {
      close(true);
      throw err;
    }

    document.addEventListener('focusin', onFocus, true);
    watcher.observe(document.body, {childList: true, subtree: true});

    return {
      close,
      typed: () => (aliasing ? typed : input.value),
      refresh: redraw,
    };
  }

  return {
    open() {
      if (broken) return false;
      // A dialog of the app's keeps the keyboard to itself; its own palette knows how to open over it.
      if ([...document.querySelectorAll(APP_DIALOG)].some(isAppDialog))
        return false;
      current = build();
      void update();

      return true;
    },
    isOpen: () => current !== null,
    close: () => current?.close(true),
    toWerk,
    stop() {
      current?.close(true);
      hideToast();
    },
  };
}
