/** The palette on the page. It exists only while open. */
import type {WerkWindow} from '../../../../packages/protocol/src/host-api/window-mods';
import {
  keyLabel,
  MAX_ALIAS,
  type Prefs,
  readPrefs,
  recordUse,
  type Row,
  sections,
  setAlias,
  toggleHidden,
  togglePin,
} from './rank';

const TOAST_MS = 4000;

/** Another dialog of the app's that is open, not one that is on its way out. */
const APP_DIALOG =
  '[role="dialog"][aria-modal="true"], [role="alertdialog"], [data-slot="dialog-content"]';

interface Open {
  /** Takes it off the page; with `restore`, the keyboard goes back to where it was. */
  close(restore: boolean): void;
}

export interface Palette {
  /** Opens it. False when the app's own should open instead. */
  open(): boolean;
  isOpen(): boolean;
  close(): void;
  /** Closes it and removes its toast. */
  stop(): void;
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

/** Where the keyboard is now, as a way back to it. */
function remember(): () => void {
  const at = document.activeElement;

  if (!(at instanceof HTMLElement) || at === document.body) return () => {};

  const selection = window.getSelection();
  // An editor (the message box) would otherwise put the cursor at its start.
  const range =
    at.isContentEditable && selection?.rangeCount
      ? selection.getRangeAt(0).cloneRange()
      : null;

  return () => {
    if (!at.isConnected) return;
    at.focus({preventScroll: true});

    if (range && at.contains(range.startContainer)) {
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    }
  };
}

export function createPalette(werk: WerkWindow): Palette {
  let current: Open | null = null;
  /** Something failed while it was open: the next press gets the app's own. */
  let broken = false;
  let toast: HTMLElement | null = null;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;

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

  function build(): Open {
    // Asked before the palette takes the keyboard, as some answers depend on where it is.
    const commands = werk.commands.list();
    let prefs = readPrefs(key => werk.storage.get(key));
    const back = remember();

    let showHidden = false;
    /** The command being given an alias. */
    let aliasing: Row | null = null;
    let typed = '';
    let rows: Row[] = [];
    let selected = 0;

    const scrim = el('div', 'myp-scrim');
    const box = el('div', 'myp-box');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-label', 'My palette');
    // The app's mark for "a command palette": its own doesn't take this one for the place to return the keyboard to.
    box.setAttribute('data-command-palette', '');

    const head = el('div', 'myp-head');
    const prompt = el('span', 'myp-prompt', '›');
    prompt.setAttribute('aria-hidden', 'true');
    const input = el('input', 'myp-input');
    input.type = 'text';
    input.spellcheck = false;
    input.autocomplete = 'off';

    const list = el('div', 'myp-list');
    list.id = 'myp-list';
    list.tabIndex = -1;

    const status = el('div', 'myp-status');
    status.setAttribute('role', 'status');

    const foot = el('div', 'myp-foot');
    const mac = navigator.platform.startsWith('Mac');

    for (const [key, what] of [
      ['↵', 'run'],
      ['⌥P', 'pin'],
      ['⌥H', 'hide'],
      ['⌥A', 'alias'],
      ['⌥S', 'show hidden'],
      ['⌘K', 'Werk’s palette'],
    ] as const) {
      const hint = el('span', '');
      hint.append(el('b', '', keyLabel(key, mac)), ` ${what}`);

      foot.append(hint);
    }

    head.append(prompt, input);
    box.append(head, list, status, foot);
    scrim.append(box);

    const select = (i: number) => {
      const options = list.querySelectorAll('[role="option"]');
      options[selected]?.setAttribute('aria-selected', 'false');
      selected = Math.max(0, Math.min(i, rows.length - 1));
      const option = options[selected];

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

    const option = (row: Row, i: number) => {
      const {command} = row;
      const node = el('div', 'myp-row');
      node.id = `myp-option-${i}`;
      node.setAttribute('role', 'option');
      node.setAttribute('aria-selected', 'false');
      if (command.unavailable) node.setAttribute('aria-disabled', 'true');
      node.append(el('span', 'myp-title', command.title));

      if (row.alias) {
        const alias = el('span', 'myp-alias', row.alias);
        alias.prepend(el('span', 'myp-hidden-text', 'alias '));
        node.append(alias);
      }

      node.append(el('span', 'myp-gap'));

      if (command.unavailable)
        node.append(el('span', 'myp-reason', command.unavailable));
      if (command.shortcut)
        node.append(el('span', 'myp-keys', command.shortcut));

      // Keeps the keyboard in the input.
      node.addEventListener('mousedown', e => e.preventDefault());
      node.addEventListener('mousemove', () => {
        if (selected !== i && !aliasing) select(i);
      });

      node.addEventListener('click', () => {
        if (aliasing) return;
        select(i);
        run();
      });

      return node;
    };

    /** Draws the list and selects `keep` if it is still there, else the row at `at`. */
    const render = (keep?: string, at = 0) => {
      const shown = sections(commands, prefs, input.value, {showHidden});
      rows = shown.flatMap(s => s.rows);
      let i = 0;
      list.textContent = '';

      for (const section of shown) {
        const group = el('div', '');
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', section.name);
        const heading = el('div', 'myp-section', section.name);
        heading.setAttribute('aria-hidden', 'true');
        group.append(heading, ...section.rows.map(row => option(row, i++)));
        list.append(group);
      }

      if (!rows.length) {
        const count = prefs.hidden.filter(id =>
          commands.some(c => c.id === id),
        ).length;

        list.append(
          el(
            'div',
            'myp-empty',
            `No matching command.${count && !showHidden ? ` ${count} hidden.` : ''}`,
          ),
        );
      }

      list.setAttribute('role', rows.length ? 'listbox' : 'status');
      list.setAttribute('aria-label', 'Commands');
      input.setAttribute('aria-expanded', String(rows.length > 0));
      const kept = rows.findIndex(r => r.command.id === keep);
      selected = 0;
      select(kept >= 0 ? kept : at);
    };

    const searching = () => {
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-label', 'Search commands');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-controls', list.id);
      input.placeholder = 'Run a command…';
      input.removeAttribute('maxlength');
      prompt.textContent = '›';
    };

    /** Turns the input into the alias of the selected command. */
    const startAlias = (row: Row) => {
      aliasing = row;
      typed = input.value;
      input.setAttribute('role', 'textbox');
      input.setAttribute('aria-label', `Alias for ${row.command.title}`);
      input.removeAttribute('aria-activedescendant');
      input.removeAttribute('aria-expanded');
      input.removeAttribute('aria-controls');
      input.removeAttribute('aria-autocomplete');
      input.maxLength = MAX_ALIAS;
      input.placeholder = 'Type an alias; empty removes it';
      input.value = row.alias ?? '';
      input.select();
      prompt.textContent = `alias “${row.command.title}” ›`;
      status.textContent = '↵ saves, Esc cancels.';
    };

    const endAlias = (keepIt: boolean) => {
      if (!aliasing) return;
      const {command} = aliasing;

      if (keepIt) {
        prefs = setAlias(prefs, command.id, input.value);
        save(prefs);
      }

      const alias = prefs.aliases[command.id];

      aliasing = null;
      // Back to what was searched.
      input.value = typed;
      searching();
      render(command.id);
      if (!keepIt) status.textContent = '';
      else if (alias)
        status.textContent = `“${command.title}” is now “${alias}”.`;
      else status.textContent = `“${command.title}” has no alias.`;
    };

    const run = () => {
      const row = rows[selected];
      if (!row) return;
      const {command} = row;

      if (command.unavailable) {
        status.textContent = `${command.title}: ${command.unavailable}`;

        return;
      }

      // First the keyboard goes back, so the command acts where the user was and may move it from there.
      close(true);
      const result = werk.commands.run(command.id);
      if (!result.ok) showToast(result.reason);
      else
        save(
          recordUse(
            readPrefs(k => werk.storage.get(k)),
            command.id,
            Date.now(),
          ),
        );
    };

    const step = (by: number) => {
      if (rows.length) select((selected + by + rows.length) % rows.length);
    };

    const showOrHide = () => {
      showHidden = !showHidden;
      render(rows[selected]?.command.id);
      if (!showHidden) status.textContent = 'Hidden commands are out of sight.';
      else if (prefs.hidden.length)
        status.textContent = 'Showing hidden commands, at the end.';
      else status.textContent = 'Nothing is hidden.';
    };

    const pin = ({command}: Row) => {
      prefs = togglePin(prefs, command.id);
      save(prefs);
      render(command.id);
      const done = prefs.pinned.includes(command.id) ? 'Pinned' : 'Unpinned';
      status.textContent = `${done} “${command.title}”.`;
    };

    const hide = ({command}: Row) => {
      const at = selected;
      prefs = toggleHidden(prefs, command.id);
      save(prefs);
      const gone = prefs.hidden.includes(command.id);
      render(gone ? undefined : command.id, at);
      status.textContent = gone
        ? `Hid “${command.title}”. ${keyLabel('⌥S', mac)} shows hidden commands.`
        : `“${command.title}” is shown again.`;
    };

    /** ⌥P, ⌥H, ⌥A and ⌥S, by the key's place: Option writes other characters on a Mac. */
    const onCommandKey = (e: KeyboardEvent) => {
      const actions: Record<string, (row: Row) => void> = {
        KeyP: pin,
        KeyH: hide,
        KeyA: startAlias,
      };

      const row = rows[selected];
      const action = actions[e.code];
      if (e.code === 'KeyS') showOrHide();
      else if (row && action) action(row);
      else return;
      e.preventDefault();
    };

    const onListKey = (e: KeyboardEvent) => {
      const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
      const moves: Record<string, () => void> = {
        ArrowDown: () => step(1),
        ArrowUp: () => step(-1),
        PageDown: () => select(selected + 10),
        PageUp: () => select(selected - 10),
        Enter: () => {
          if (!e.repeat) run();
        },
      };

      if (ctrl && e.key === 'n') moves.ArrowDown?.();
      else if (ctrl && e.key === 'p') moves.ArrowUp?.();
      else if (moves[e.key]) moves[e.key]?.();
      else {
        if (e.altKey && !e.ctrlKey && !e.metaKey) onCommandKey(e);

        return;
      }

      e.preventDefault();
    };

    const onKey = (e: KeyboardEvent) => {
      // Nothing typed here is for the rest of the app.
      e.stopPropagation();
      if (e.isComposing) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        if (aliasing) endAlias(false);
        else close(true);
      } else if (e.key === 'Tab') e.preventDefault();
      else if (!aliasing) onListKey(e);
      else if (e.key === 'Enter') {
        e.preventDefault();
        if (!e.repeat) endAlias(true);
      }
    };

    /** For what an event runs: a failure closes it, and the app's own palette opens from then on. */
    const safely =
      <E>(fn: (e: E) => void) =>
      (e: E) => {
        try {
          fn(e);
        } catch (err) {
          broken = true;
          close(true);
          showToast('My palette failed. Press again for Werk’s own.');
          throw err;
        }
      };

    box.addEventListener('keydown', safely(onKey));
    input.addEventListener(
      'input',
      safely(() => {
        if (aliasing) return;
        status.textContent = '';
        render();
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
          if (!(node instanceof Element) || node === scrim) continue;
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

    return {close};
  }

  return {
    open() {
      if (broken) return false;
      // A dialog of the app's keeps the keyboard to itself; its own palette knows how to open over it.
      if ([...document.querySelectorAll(APP_DIALOG)].some(isAppDialog))
        return false;
      current = build();

      return true;
    },
    isOpen: () => current !== null,
    close: () => current?.close(true),
    stop() {
      current?.close(true);
      hideToast();
    },
  };
}
