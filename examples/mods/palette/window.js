// Made by build.mjs from src/: change that, not this.
(() => {
  // src/style.ts
  const STYLE = `
.myp-scrim {
  position: absolute; inset: 0; pointer-events: auto;
  display: flex; justify-content: center; align-items: flex-start; padding: 10vh 16px 16px;
  background: color-mix(in srgb, var(--color-canvas) 45%, transparent);
  -webkit-app-region: no-drag;
}
.myp-box {
  display: flex; flex-direction: column; width: min(540px, 100%); max-height: min(520px, 80vh);
  background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-top: 2px solid var(--color-primary);
  border-radius: var(--radius-xs, 4px); box-shadow: 0 18px 48px -12px rgb(0 0 0 / 0.35);
  font: 13px/1.3 var(--font-sans); overflow: hidden; text-align: left;
}
.myp-head { display: flex; align-items: center; gap: 8px; padding: 0 10px; border-bottom: 1px solid var(--color-hairline); }
.myp-prompt { font-family: var(--font-mono); color: var(--color-muted-ink); white-space: nowrap; }
.myp-input {
  flex: 1; min-width: 0; height: 34px; border: 0; outline: 0; background: transparent;
  color: inherit; font: 13px var(--font-mono);
}
.myp-input::placeholder { color: var(--color-muted-ink); }
.myp-list { overflow-y: auto; min-height: 0; padding-bottom: 4px; }
.myp-section {
  padding: 8px 10px 2px; color: var(--color-muted-ink);
  font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase;
}
.myp-row {
  display: flex; align-items: center; gap: 8px; height: 24px; padding: 0 10px 0 8px;
  border-left: 2px solid transparent; cursor: pointer; white-space: nowrap;
}
.myp-row[aria-selected="true"] { background: var(--color-selected); color: var(--color-on-selected); border-left-color: var(--color-primary); }
.myp-row[aria-disabled="true"] { cursor: default; }
.myp-title { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.myp-row[aria-disabled="true"] .myp-title { opacity: 0.45; }
.myp-alias {
  font: 11px var(--font-mono); padding: 0 5px; border-radius: 3px;
  border: 1px solid var(--color-hairline-strong); color: var(--color-muted-ink);
}
.myp-gap { flex: 1; }
.myp-reason { overflow: hidden; text-overflow: ellipsis; min-width: 0; font-size: 11px; color: var(--color-muted-ink); }
.myp-keys { font: 11px var(--font-mono); color: var(--color-muted-ink); }
.myp-row[aria-selected="true"] :is(.myp-alias, .myp-reason, .myp-keys) { color: inherit; }
.myp-empty { padding: 12px 10px; color: var(--color-muted-ink); }
.myp-status { padding: 0 10px; color: var(--color-muted-ink); font-size: 11px; }
.myp-status:not(:empty) { padding-block: 4px; border-top: 1px solid var(--color-hairline); }
.myp-foot {
  display: flex; flex-wrap: wrap; gap: 2px 10px; padding: 5px 10px;
  border-top: 1px solid var(--color-hairline); color: var(--color-muted-ink); font-size: 11px;
}
.myp-foot b { font: 11px var(--font-mono); color: var(--color-ink); }
.myp-hidden-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.myp-toast {
  position: absolute; left: 50%; bottom: 24px; transform: translateX(-50%); max-width: min(520px, 90%);
  padding: 8px 12px; background: var(--color-surface); color: var(--color-ink);
  border: 1px solid var(--color-hairline-strong); border-left: 2px solid var(--color-primary);
  border-radius: var(--radius-xs, 4px); box-shadow: 0 8px 24px -8px rgb(0 0 0 / 0.3); font: 12px var(--font-sans);
}
`;

  // src/rank.ts
  const HALF_LIFE = 5 * 24 * 60 * 60 * 1e3;
  const RECENT = 5;
  const MAX_ALIAS = 24;
  const MAX_REMEMBERED = 300;
  const isRecord = v =>
    typeof v === 'object' && v !== null && !Array.isArray(v);

  const strings = v =>
    Array.isArray(v) ? v.filter(s => typeof s === 'string') : [];

  function readPrefs(get) {
    const aliases = get('aliases');
    const usage = get('usage');

    return {
      pinned: strings(get('pinned')),
      hidden: strings(get('hidden')),
      aliases: Object.fromEntries(
        Object.entries(isRecord(aliases) ? aliases : {}).filter(
          e => typeof e[1] === 'string' && e[1] !== '',
        ),
      ),
      usage: Object.fromEntries(
        Object.entries(isRecord(usage) ? usage : {}).filter(
          e =>
            isRecord(e[1]) &&
            Number.isFinite(e[1].score) &&
            Number.isFinite(e[1].at),
        ),
      ),
    };
  }

  function frecency(prefs, id, now) {
    const used = prefs.usage[id];

    return used
      ? used.score * 0.5 ** (Math.max(0, now - used.at) / HALF_LIFE)
      : 0;
  }

  function recordUse(prefs, id, now) {
    const usage = {
      ...prefs.usage,
      [id]: {score: frecency(prefs, id, now) + 1, at: now},
    };

    const kept = Object.entries(usage)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_REMEMBERED);

    return {...prefs, usage: Object.fromEntries(kept)};
  }

  const toggle = (list, id) =>
    list.includes(id) ? list.filter(x => x !== id) : [...list, id];

  const togglePin = (prefs, id) => ({
    ...prefs,
    pinned: toggle(prefs.pinned, id),
    hidden: prefs.hidden.filter(x => x !== id),
  });

  const toggleHidden = (prefs, id) => ({
    ...prefs,
    hidden: toggle(prefs.hidden, id),
    pinned: prefs.pinned.filter(x => x !== id),
  });

  const normalize = text => text.trim().toLowerCase().replace(/\s+/g, ' ');
  const keyLabel = (key, mac) =>
    mac ? key : key.replace('⌥', 'Alt+').replace('⌘', 'Ctrl+');

  function setAlias(prefs, id, alias) {
    const next = normalize(alias).slice(0, MAX_ALIAS);
    const aliases = Object.fromEntries(
      Object.entries(prefs.aliases).filter(([k, v]) => k !== id && v !== next),
    );

    return {...prefs, aliases: next ? {...aliases, [id]: next} : aliases};
  }

  function wordMatch(q, text) {
    let best = 0;

    for (let at = text.indexOf(q); at >= 0; at = text.indexOf(q, at + 1)) {
      if (at > 0 && !/[\s/:(\-_.“"]/.test(text[at - 1] ?? '')) continue;
      const whole = !/^[\p{L}\p{N}]/u.test(text.slice(at + q.length));
      const place = (at === 0 ? 3 : 1) + (whole ? 1 : 0);
      if (place > best) best = place;
    }

    return best;
  }

  function inOrder(q, text) {
    let i = 0;
    for (const char of text) if (char === q[i]) i++;

    return i === q.length;
  }

  function match(q, command, alias) {
    if (alias === q) return [6, 0];
    if (alias?.startsWith(q)) return [5, 0];
    const title = command.title.toLowerCase();
    const word = wordMatch(q, title);
    if (word) return [4, word];
    if (title.includes(q)) return [3, 0];
    const all = `${title} ${command.keywords?.toLowerCase() ?? ''}`;
    if (q.split(' ').every(term => all.includes(term))) return [2, 0];
    if (q.length > 1 && inOrder(q.replaceAll(' ', ''), title)) return [1, 0];

    return null;
  }

  function sections(
    commands,
    prefs,
    query,
    {showHidden = false, now = Date.now()} = {},
  ) {
    const q = normalize(query);
    const hidden = new Set(prefs.hidden);
    const pinned = new Set(prefs.pinned);
    const row = command => ({
      command,
      ...(prefs.aliases[command.id] ? {alias: prefs.aliases[command.id]} : {}),
      pinned: pinned.has(command.id),
      hidden: hidden.has(command.id),
    });

    const ranked = rows =>
      rows
        .map((r, index) => ({
          r,
          index,
          fit: match(q, r.command, r.alias),
          used: frecency(prefs, r.command.id, now),
        }))
        .flatMap(x => (x.fit ? [{...x, fit: x.fit}] : []))
        .sort(
          (a, b) =>
            Number(Boolean(a.r.command.unavailable)) -
              Number(Boolean(b.r.command.unavailable)) ||
            b.fit[0] - a.fit[0] ||
            b.used - a.used ||
            Number(b.r.pinned) - Number(a.r.pinned) ||
            b.fit[1] - a.fit[1] ||
            a.index - b.index,
        )
        .map(x => x.r);

    const all = commands.map(row);
    const shown = all.filter(r => !r.hidden);
    const out = [];

    if (q) out.push({name: 'Matches', rows: ranked(shown)});
    else {
      const byId = new Map(shown.map(r => [r.command.id, r]));
      const top = prefs.pinned.flatMap(id => byId.get(id) ?? []);
      const recent = shown
        .filter(r => !r.pinned && !r.command.unavailable)
        .map(r => ({r, used: frecency(prefs, r.command.id, now)}))
        .filter(x => x.used > 0.05)
        .sort((a, b) => b.used - a.used)
        .slice(0, RECENT)
        .map(x => x.r);

      const taken = /* @__PURE__ */ new Set([...top, ...recent]);
      const rest = shown.filter(r => !taken.has(r));
      out.push(
        {name: 'Pinned', rows: top},
        {name: 'Recent', rows: recent},
        {
          name: 'All',
          rows: [
            ...rest.filter(r => !r.command.unavailable),
            ...rest.filter(r => r.command.unavailable),
          ],
        },
      );
    }

    if (showHidden) {
      const rows = all.filter(r => r.hidden);
      out.push({name: 'Hidden', rows: q ? ranked(rows) : rows});
    }

    return out.filter(s => s.rows.length);
  }

  // src/view.ts
  const TOAST_MS = 4e3;
  const APP_DIALOG =
    '[role="dialog"][aria-modal="true"], [role="alertdialog"], [data-slot="dialog-content"]';

  const isAppDialog = el2 =>
    !el2.closest(
      '[data-werk-mod], [data-closed], [data-ending-style], [inert]',
    );

  function el(tag, className, text) {
    const node = document.createElement(tag);
    node.className = className;
    if (text !== void 0) node.textContent = text;

    return node;
  }

  function remember() {
    const at = document.activeElement;

    if (!(at instanceof HTMLElement) || at === document.body) return () => {};

    const selection = window.getSelection();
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

  function createPalette(werk2) {
    let current = null;
    let broken = false;
    let toast = null;
    let toastTimer;

    const takeOff = part => {
      const layer = part.parentElement;
      part.remove();
      if (layer && !layer.childElementCount) layer.remove();
    };

    const hideToast = () => {
      clearTimeout(toastTimer);
      if (toast) takeOff(toast);
      toast = null;
    };

    const showToast = text => {
      hideToast();
      toast = el('div', 'myp-toast', text);
      toast.setAttribute('role', 'alert');
      werk2.ui.root().append(toast);
      toastTimer = setTimeout(hideToast, TOAST_MS);
    };

    const save = prefs => {
      for (const [key, value] of Object.entries(prefs))
        werk2.storage.set(key, value);
    };

    function build() {
      const commands = werk2.commands.list();
      let prefs = readPrefs(key => werk2.storage.get(key));
      const back = remember();
      let showHidden = false;
      let aliasing = null;
      let typed = '';
      let rows = [];
      let selected = 0;
      const scrim = el('div', 'myp-scrim');
      const box = el('div', 'myp-box');
      box.setAttribute('role', 'dialog');
      box.setAttribute('aria-modal', 'true');
      box.setAttribute('aria-label', 'My palette');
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
      ]) {
        const hint = el('span', '');
        hint.append(el('b', '', keyLabel(key, mac)), ` ${what}`);
        foot.append(hint);
      }

      head.append(prompt, input);
      box.append(head, list, status, foot);
      scrim.append(box);

      const select = i => {
        const options = list.querySelectorAll('[role="option"]');
        options[selected]?.setAttribute('aria-selected', 'false');
        selected = Math.max(0, Math.min(i, rows.length - 1));
        const option2 = options[selected];

        if (!option2) {
          input.removeAttribute('aria-activedescendant');

          return;
        }

        option2.setAttribute('aria-selected', 'true');
        input.setAttribute('aria-activedescendant', option2.id);
        if (selected === 0) list.scrollTop = 0;
        else option2.scrollIntoView({block: 'nearest'});
      };

      const option = (row, i) => {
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

      const render = (keep, at = 0) => {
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

      const startAlias = row => {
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

      const endAlias = keepIt => {
        if (!aliasing) return;
        const {command} = aliasing;

        if (keepIt) {
          prefs = setAlias(prefs, command.id, input.value);
          save(prefs);
        }

        const alias = prefs.aliases[command.id];
        aliasing = null;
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

        close(true);
        const result = werk2.commands.run(command.id);
        if (!result.ok) showToast(result.reason);
        else
          save(
            recordUse(
              readPrefs(k => werk2.storage.get(k)),
              command.id,
              Date.now(),
            ),
          );
      };

      const step = by => {
        if (rows.length) select((selected + by + rows.length) % rows.length);
      };

      const showOrHide = () => {
        showHidden = !showHidden;
        render(rows[selected]?.command.id);
        if (!showHidden)
          status.textContent = 'Hidden commands are out of sight.';
        else if (prefs.hidden.length)
          status.textContent = 'Showing hidden commands, at the end.';
        else status.textContent = 'Nothing is hidden.';
      };

      const pin = ({command}) => {
        prefs = togglePin(prefs, command.id);
        save(prefs);
        render(command.id);
        const done = prefs.pinned.includes(command.id) ? 'Pinned' : 'Unpinned';
        status.textContent = `${done} “${command.title}”.`;
      };

      const hide = ({command}) => {
        const at = selected;
        prefs = toggleHidden(prefs, command.id);
        save(prefs);
        const gone = prefs.hidden.includes(command.id);
        render(gone ? void 0 : command.id, at);
        status.textContent = gone
          ? `Hid “${command.title}”. ${keyLabel('⌥S', mac)} shows hidden commands.`
          : `“${command.title}” is shown again.`;
      };

      const onCommandKey = e => {
        const actions = {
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

      const onListKey = e => {
        const ctrl = e.ctrlKey && !e.metaKey && !e.altKey;
        const moves = {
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

      const onKey = e => {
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

      const safely = fn => e => {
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

      const onFocus = e => {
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

      const close = restore => {
        if (teardown() && restore) back();
      };

      try {
        searching();
        render();
        hideToast();
        werk2.ui.root().append(scrim);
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

  // src/main.ts
  const palette = createPalette(werk);
  werk.ui.style(STYLE);
  werk.palette.replace(() => {
    if (!palette.isOpen()) return palette.open();
    palette.close();

    return false;
  });

  werk.keys.on('Cmd+Shift+K', () => {
    if (palette.isOpen()) palette.close();
    else palette.open();
  });

  werk.onStop(() => palette.stop());
})();
