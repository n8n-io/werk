import type {WerkWindow} from '@n8n-werk/protocol/host-api/window-mods';

import type {WindowModBridge} from '../shared/window-mods';

/**
 * Makes `werk` for a mod, in the mod's own script context. It is handed there as text (`toString`), so it can use
 * nothing from outside itself. Everything a mod registers goes through here, which is what lets a stop undo all of it.
 */
export function windowModKit(bridge: WindowModBridge): void {
  const {mod, mac} = bridge;
  const MAX_STORED = 1024 * 1024;
  const RUN_GAP_MS = 1000;
  const TYPING =
    'input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="submit"]), textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], .xterm, .monaco-editor';

  const OVERLAY =
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

  // The one way to the network that a content policy doesn't cover.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection'])
    Reflect.deleteProperty(globalThis, name);

  let live = true;
  /** How to undo each thing the mod registered. */
  const undo = new Set<() => void>();
  const stops: (() => void)[] = [];

  /** With where in the mod it came from, without the kit's own part of the way there. */
  const describe = (err: unknown): string => {
    try {
      if (!(err instanceof Error)) return String(err);
      const text = `${err.name}: ${err.message}`;
      const own = (err.stack ?? '')
        .split('\n')
        .filter(line => line.includes('werk-mod:'));

      return [text, ...own].join('\n');
    } catch {
      return 'Unknown error';
    }
  };

  const fail = (err: unknown) => bridge.failed(describe(err));

  /** Calls the mod's code so that nothing it throws gets out. */
  const guard =
    <A extends unknown[]>(fn: (...args: A) => unknown) =>
    (...args: A): unknown => {
      try {
        const result = fn(...args);
        if (result instanceof Promise) result.catch(fail);

        return result;
      } catch (err) {
        fail(err);

        return undefined;
      }
    };

  const check = (ok: boolean, what: string) => {
    if (!ok) throw new TypeError(`werk.${what}`);
  };

  const isFn = (fn: unknown, what: string) =>
    check(typeof fn === 'function', `${what} needs a function.`);

  /** Keeps how to undo something, and gives the mod a way to do it sooner. */
  const registered = (remove: () => void): (() => void) => {
    const once = () => {
      if (undo.delete(once)) remove();
    };

    undo.add(once);

    return once;
  };

  const nothing = () => {};

  // ---- Keys ----

  interface Press {
    key: string;
    cmd: boolean;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
  }

  interface Binding {
    presses: Press[];
    run: (event: KeyboardEvent) => unknown;
  }

  const NAMES: Record<string, string> = {
    esc: 'Escape',
    return: 'Enter',
    space: ' ',
    plus: '+',
    up: 'ArrowUp',
    down: 'ArrowDown',
    left: 'ArrowLeft',
    right: 'ArrowRight',
    del: 'Delete',
  };

  const parsePress = (text: string): Press => {
    const parts = text.split('+');
    const last = parts.pop() ?? '';
    const press = {key: '', cmd: false, ctrl: false, alt: false, shift: false};

    for (const part of parts) {
      const name = part.toLowerCase();
      if (name === 'cmd') press[mac ? 'cmd' : 'ctrl'] = true;
      else if (name === 'ctrl') press.ctrl = true;
      else if (name === 'alt' || name === 'option') press.alt = true;
      else if (name === 'shift') press.shift = true;
      else throw new TypeError(`werk.keys: "${part}" in "${text}" is no key.`);
    }

    const named = NAMES[last.toLowerCase()] ?? last;
    if (!named || (named.length > 1 && !/^[A-Z][A-Za-z0-9]+$/.test(named)))
      throw new TypeError(
        `werk.keys: "${text}" is no key. Write e.g. "Cmd+Shift+P", "Escape" or "g t".`,
      );
    press.key = named;

    return press;
  };

  const matches = (p: Press, e: KeyboardEvent): boolean => {
    if (e.metaKey !== p.cmd || e.ctrlKey !== p.ctrl || e.altKey !== p.alt)
      return false;

    const letter = /^[a-z]$/i.test(p.key);
    const held = p.cmd || p.ctrl || p.alt;

    if (letter && (held || p.shift)) {
      // By place too: Alt writes another character on a Mac, and a Cyrillic layout has no Latin letters.
      const same =
        e.key.toLowerCase() === p.key.toLowerCase() ||
        (!/^[a-z]$/i.test(e.key) && e.code === `Key${p.key.toUpperCase()}`);

      return same && e.shiftKey === p.shift;
    }

    // Written alone, a character says itself whether Shift makes it: `G`, `?`.
    if (p.key.length === 1 && p.key !== ' ' && !p.shift) return e.key === p.key;
    const digit = /^[0-9]$/.test(p.key) && e.code === `Digit${p.key}`;

    return (e.key === p.key || digit) && e.shiftKey === p.shift;
  };

  const bindings: Binding[] = [];
  /** How far a run of keys has come: what may still follow, and since when. */
  let under: {bindings: Binding[]; at: number; since: number} | null = null;

  const isTyping = (e: KeyboardEvent): boolean => {
    const target = e.composedPath()[0];
    if (!(target instanceof Element)) return false;
    if (target.closest(TYPING)) return true;

    // An open dialog or menu has keys of its own, unless it's the mod's.
    return !root?.contains(target) && target.closest(OVERLAY) !== null;
  };

  /** Whether the keyboard is in the part of the page of another mod, whose keys are its own. */
  const inOtherMod = (e: KeyboardEvent): boolean => {
    for (const node of e.composedPath()) {
      if (!(node instanceof Element)) continue;
      const own = node.closest<HTMLElement>('[data-werk-mod]');
      if (own) return own.dataset.werkMod !== mod.id;
    }

    return false;
  };

  const isMine = (e: KeyboardEvent): boolean =>
    !e.defaultPrevented &&
    !e.isComposing &&
    // What a press says while an input method is about to compose.
    e.keyCode !== 229 &&
    !inOtherMod(e);

  const captures: ((event: KeyboardEvent) => unknown)[] = [];

  const onCapture = (e: KeyboardEvent) => {
    if (!captures.length || !isMine(e)) return;

    // A copy, as one may take itself out.
    for (const handler of captures.slice()) {
      if (handler(e) !== true) continue;
      under = null;
      e.preventDefault();
      e.stopPropagation();

      return;
    }
  };

  const onKey = (e: KeyboardEvent) => {
    if (!isMine(e)) return;
    if (/^(Shift|Control|Alt|Meta|CapsLock)$/.test(e.key)) return;
    if (bindings.length === 0) return;

    const target = e.composedPath()[0];
    const at = target instanceof Element ? target : null;
    // A shell and an editor in it use Ctrl themselves; Cmd never reaches them.
    if (at?.closest('.xterm') && !e.metaKey) return;

    const plain = !e.metaKey && !e.ctrlKey;
    // A focused button is pressed with these.
    const pressesIt =
      (e.key === 'Enter' || e.key === ' ') &&
      at?.closest('button, a[href], summary, [role="button"], [role="tab"]');

    if (plain && (isTyping(e) || pressesIt)) {
      under = null;

      return;
    }

    const from =
      under && e.timeStamp - under.since <= RUN_GAP_MS ? under : null;

    const next = (list: Binding[], i: number) =>
      list.filter(b => b.presses[i] && matches(b.presses[i], e));

    let step = from?.at ?? 0;
    let found = from ? next(from.bindings, step) : [];

    if (!found.length) {
      step = 0;
      found = next(bindings, 0);
    }

    under = null;
    if (!found.length) return;
    e.preventDefault();
    e.stopPropagation();
    // The newest wins, as a mod may replace its own.
    const done = found.findLast(b => b.presses.length === step + 1);
    if (done) done.run(e);
    else under = {bindings: found, at: step + 1, since: e.timeStamp};
  };

  // After the app's own shortcuts, which listen on the window and keep what they take. A press goes through every
  // mod's listener on the document before any on the root below it, so what modes capture comes before single keys.
  document.addEventListener('keydown', onCapture, true);
  document.documentElement.addEventListener('keydown', onKey, true);

  // ---- Elements ----

  let root: HTMLElement | null = null;

  const element = (tag: 'div' | 'style') => {
    const el = document.createElement(tag);
    el.dataset.werkMod = mod.id;

    return el;
  };

  // ---- Storage ----

  const stored = new Map(Object.entries(bridge.stored));

  // ---- Settings ----

  let settings = {...bridge.settings};
  const settingListeners = new Set<(changed: typeof settings) => unknown>();

  // A setting may be named as something every object has, and one that's cleared isn't there.
  const settingIn = (from: typeof settings, key: string) =>
    Object.hasOwn(from, key) ? from[key] : undefined;

  const settingsOff = bridge.watchSettings(next => {
    const changed = Object.fromEntries(
      [...new Set([...Object.keys(settings), ...Object.keys(next)])]
        .filter(key => settingIn(settings, key) !== settingIn(next, key))
        .map(key => [key, settingIn(next, key)]),
    ) as typeof settings;

    settings = {...next};
    if (!Object.keys(changed).length) return;
    for (const tell of settingListeners) tell({...changed});
  });

  /** Whether the mod changed the page's colours, so they're read again once its styles are gone. */
  let recolored = false;

  const werk: WerkWindow = {
    mod: {id: mod.id, name: mod.name},
    onStop(fn) {
      isFn(fn, 'onStop');
      stops.push(fn);
    },
    commands: {
      list: () => (live ? bridge.listCommands() : []),
      run: id =>
        live
          ? bridge.runCommand(String(id))
          : {ok: false, reason: 'This mod has stopped.'},
      register(command) {
        isFn(command?.run, 'commands.register');
        const {id, title, keywords, run} = command;
        check(
          typeof id === 'string' && /^[\w.-]{1,64}$/.test(id),
          'commands.register needs an id of letters, digits, ".", "_" and "-".',
        );

        check(
          typeof title === 'string' && title.trim() !== '',
          'commands.register needs a title.',
        );

        if (!live) return nothing;

        return registered(
          bridge.addCommand(
            {
              id,
              title: title.trim(),
              ...(keywords ? {keywords: String(keywords)} : {}),
            },
            // Without the mod's result, which the app has no use for and may not be able to take over.
            () => void guard(run)(),
          ),
        );
      },
    },
    keys: {
      on(keys, run) {
        isFn(run, 'keys.on');
        const presses = String(keys).trim().split(/\s+/).map(parsePress);
        if (!live) return nothing;
        const binding = {presses, run: guard(run)};
        bindings.push(binding);

        return registered(() => {
          bindings.splice(bindings.indexOf(binding), 1);
          under = null;
        });
      },
      capture(handler) {
        isFn(handler, 'keys.capture');
        if (!live) return nothing;
        const own = guard(handler);
        captures.push(own);

        return registered(() => void captures.splice(captures.indexOf(own), 1));
      },
      isMine: event => live && isMine(event),
    },
    focus: {
      set: region => live && bridge.setFocus(region),
      save: () => (live ? bridge.saveFocus() : () => false),
    },
    composer: {
      text: () => (live ? bridge.composerText() : ''),
      insert: text => live && bridge.insertInComposer(String(text)),
    },
    ui: {
      root() {
        if (!root) {
          root = element('div');
          root.style.cssText =
            'position:fixed;inset:0;z-index:9000;pointer-events:none;';
        }

        if (live && !root.isConnected) document.body.append(root);

        return root;
      },
      style(css) {
        const style = element('style');
        style.textContent = String(css);
        if (!live) return nothing;
        document.head.append(style);

        return registered(() => style.remove());
      },
    },
    theme: {
      mode: () => bridge.colorMode(),
      onChange(fn) {
        isFn(fn, 'theme.onChange');
        if (!live) return nothing;
        const tell = guard(fn);

        return registered(bridge.watchColorMode(mode => void tell(mode)));
      },
      changed() {
        if (!live) return;
        recolored = true;
        bridge.colorsChanged();
      },
    },
    palette: {
      open: query =>
        live && bridge.openPalette(query === undefined ? '' : String(query)),
      replace(open) {
        isFn(open, 'palette.replace');
        if (!live) return nothing;

        return registered(
          bridge.replacePalette(() => {
            try {
              return open() !== false;
            } catch (err) {
              fail(err);

              return false;
            }
          }),
        );
      },
    },
    questions: {
      watch(fn) {
        isFn(fn, 'questions.watch');
        if (!live) return nothing;
        const tell = guard(fn);

        return registered(bridge.watchQuestions(q => void tell(q)));
      },
      answer: (id, answers) =>
        live && bridge.answerQuestion(String(id), {...answers}),
    },
    approvals: {
      waiting: () => live && bridge.approvalWaiting(),
      onChange(fn) {
        isFn(fn, 'approvals.onChange');
        if (!live) return nothing;
        const tell = guard(fn);

        return registered(bridge.watchApproval(now => void tell(now)));
      },
    },
    settings: {
      get<T>(key: string) {
        return settingIn(settings, key) as T | undefined;
      },
      onChange(fn) {
        isFn(fn, 'settings.onChange');
        if (!live) return nothing;
        const tell = guard(fn);
        settingListeners.add(tell);

        return registered(() => void settingListeners.delete(tell));
      },
    },
    storage: {
      get<T>(key: string) {
        const json = stored.get(key);

        return json === undefined ? undefined : (JSON.parse(json) as T);
      },
      set(key, value) {
        check(
          typeof key === 'string' && key.length > 0 && key.length <= 200,
          'storage needs a key of 1 to 200 characters.',
        );

        const json = JSON.stringify(value) as string | undefined;
        if (json === undefined) return werk.storage.delete(key);
        let size = key.length + json.length;
        for (const [k, v] of stored) if (k !== key) size += k.length + v.length;
        check(size <= MAX_STORED, 'storage holds 1 MB at most.');
        if (!live || stored.get(key) === json) return;
        stored.set(key, json);
        bridge.store(key, json);
      },
      delete(key) {
        if (live && stored.delete(key)) bridge.store(key, undefined);
      },
    },
    host: {
      async call<T>(method: string, payload?: unknown) {
        if (!live) throw new Error('This mod has stopped.');
        if (!bridge.hasHost) throw new Error('This mod has no host.ts.');

        return (await bridge.callHost(String(method), payload)) as T;
      },
      on(event, fn) {
        isFn(fn, 'host.on');
        if (!live) return nothing;
        const tell = guard(fn);

        return registered(
          bridge.onHostEvent(String(event), data => void tell(data)),
        );
      },
    },
  };

  for (const part of Object.values(werk))
    if (typeof part === 'object') Object.freeze(part);

  Object.defineProperty(globalThis, 'werk', {
    value: Object.freeze(werk),
    enumerable: true,
  });

  // What its own listeners, timers and promises throw comes only to its own context.
  const onError = (e: ErrorEvent) => fail(e.error ?? e.message);
  const onRejection = (e: PromiseRejectionEvent) => fail(e.reason);
  addEventListener('error', onError);
  addEventListener('unhandledrejection', onRejection);

  bridge.ready(() => {
    if (!live) return [];
    const problems: string[] = [];

    // While it can still use everything, the latest first, as each may rely on what came before.
    for (const stop of stops.reverse()) {
      try {
        stop();
      } catch (err) {
        problems.push(describe(err));
      }
    }

    live = false;

    for (const remove of undo) {
      try {
        remove();
      } catch (err) {
        problems.push(describe(err));
      }
    }

    try {
      if (recolored) bridge.colorsChanged();
    } catch (err) {
      problems.push(describe(err));
    }

    document.removeEventListener('keydown', onCapture, true);
    document.documentElement.removeEventListener('keydown', onKey, true);
    removeEventListener('error', onError);
    removeEventListener('unhandledrejection', onRejection);
    settingsOff();
    root?.remove();

    return problems;
  });
}
