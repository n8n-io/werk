/** Runs mods' scripts in this window: keeps what runs the same as what the host says should. */
import type {
  ModEventPayload,
  ModWindowRun,
} from '@n8n-werk/protocol/host-api/mods';
import {useSyncExternalStore} from 'react';

import {
  composerText,
  insertInComposer,
} from '@/features/composer/composer-access';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {dismissNotice, showNotice} from '@/lib/notify';
import {IS_MAC} from '@/lib/platform';
import {colorsChanged, getColorMode, watchColorMode} from '@/lib/theme';

import type {
  WindowModBridge,
  WindowModsOff,
} from '../../../../../shared/window-mods';
import {
  addWindowCommand,
  answerQuestion,
  currentApp,
  isApprovalWaiting,
  listCommands,
  replacePalette,
  runCommand,
  saveFocus,
  watchApproval,
  watchQuestions,
} from './app-side';
import {announceOpens} from './outside';
import {isUserPressing, watchPresses} from './press';

/** Different errors kept for a mod's page, and sent on for its log. */
const MAX_ERRORS = 10;
const MAX_ERROR_CHARS = 2000;

/** How one mod's script is doing, for its page in Settings. */
export interface WindowModState {
  /** `stuck`: it couldn't be stopped cleanly, so nothing of it starts before the window is loaded again. */
  phase: 'running' | 'failed' | 'stuck';
  errors: readonly {message: string; count: number}[];
}

type Settings = ModWindowRun['settings'];

interface Running extends WindowModState {
  run: string;
  name: string;
  settings: Settings;
  /** Tells the mod its settings, once it listens. */
  tellSettings?: (settings: Settings) => void;
  /** Ends it; null once it has ended. Returns what went wrong. */
  stop: (() => string[]) | null;
}

export interface WindowModsState {
  mods: ReadonlyMap<string, WindowModState>;
  off: WindowModsOff | null;
}

const running = new Map<string, Running>();
let off: WindowModsOff | null = null;
let state: WindowModsState = {mods: new Map(), off};
const listeners = new Set<() => void>();

function changed() {
  state = {
    mods: new Map(
      [...running].map(([id, {phase, errors}]) => [id, {phase, errors}]),
    ),
    off,
  };

  for (const listener of listeners) listener();
}

export const useWindowModsState = (): WindowModsState =>
  useSyncExternalStore(
    listener => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    () => state,
  );

function addError(id: string, mod: Running, text: string): void {
  const message = text.slice(0, MAX_ERROR_CHARS);
  const known = mod.errors.find(e => e.message === message);

  if (known) {
    mod.errors = mod.errors.map(e =>
      e === known ? {message, count: e.count + 1} : e,
    );
  } else if (mod.errors.length < MAX_ERRORS) {
    mod.errors = [...mod.errors, {message, count: 1}];
    // For the agent, which reads a mod's log.
    host.modsReportUiError({id, message}).catch(() => {});
  } else return;

  changed();
}

function startOne(item: ModWindowRun, code: string, storage: object): void {
  const preload = window.n8nWerkWindowMods;
  if (!preload) return;
  const {id, name} = item;
  let live = true;
  let kitStop: (() => string[]) | null = null;
  const undo = new Set<() => void>();

  const mod: Running = {
    run: item.run,
    name,
    settings: item.settings,
    phase: 'running',
    errors: [],
    stop: () => {
      if (!live) return [];
      let problems: string[];

      try {
        problems = kitStop?.() ?? [];
      } catch (err) {
        problems = [String(err)];
      }

      live = false;
      // The kit has done all this unless it broke.
      for (const remove of undo) remove();
      undo.clear();
      for (const el of document.querySelectorAll<HTMLElement>(
        '[data-werk-mod]',
      ))
        if (el.dataset.werkMod === id) el.remove();

      return problems;
    },
  };

  const until = (remove: () => void) => {
    undo.add(remove);

    return () => {
      undo.delete(remove);
      remove();
    };
  };

  const bridge: WindowModBridge = {
    mod: {id, name},
    mac: IS_MAC,
    hasHost: item.hasHost,
    stored: Object.fromEntries(
      Object.entries(storage).map(([k, v]) => [k, JSON.stringify(v)]),
    ),
    settings: item.settings,
    watchSettings: fn => {
      mod.tellSettings = fn;

      return () => {
        mod.tellSettings = undefined;
      };
    },
    ready: stop => {
      // Only the kit's, which comes first; the mod can reach this too.
      kitStop ??= stop;
    },
    started: () => {
      if (!mod.errors.length || !live) return;
      // Half a mod is worse than none.
      finish(id, mod, 'failed');
    },
    failed: message => {
      if (live) addError(id, mod, message);
    },
    listCommands: () => (live ? listCommands() : []),
    runCommand: command =>
      live
        ? runCommand(command, isUserPressing())
        : {ok: false, reason: 'This mod has stopped.'},
    addCommand: ({id: commandId, title, keywords}, run) =>
      live
        ? until(
            addWindowCommand({
              modId: id,
              modName: name,
              id: commandId,
              title: title.slice(0, 120),
              ...(keywords ? {keywords: keywords.slice(0, 500)} : {}),
              run,
            }),
          )
        : () => {},
    setFocus: region => live && currentApp().focus(region),
    saveFocus: () => (live ? saveFocus() : () => false),
    openPalette: query => live && currentApp().openPalette(query),
    colorMode: getColorMode,
    watchColorMode: fn => (live ? until(watchColorMode(fn)) : () => {}),
    colorsChanged: () => {
      if (live) colorsChanged();
    },
    approvalWaiting: () => live && isApprovalWaiting(),
    watchApproval: fn => (live ? until(watchApproval(fn)) : () => {}),
    composerText: () => (live ? composerText() : ''),
    insertInComposer: text => live && insertInComposer(text),
    replacePalette: open => (live ? until(replacePalette(open)) : () => {}),
    watchQuestions: fn => (live ? until(watchQuestions(fn)) : () => {}),
    answerQuestion: (question, answers) =>
      live && isUserPressing() && answerQuestion(question, answers),
    store: (key, json) => {
      if (!live) return;
      host
        .modsWindowStore({
          id,
          key,
          ...(json === undefined ? {} : {value: JSON.parse(json) as unknown}),
        })
        .catch((err: unknown) => addError(id, mod, ipcErrorMessage(err)));
    },
    callHost: (method, payload) =>
      live
        ? host.modsRpc({id, method, payload}).catch((err: unknown) => {
            throw new Error(ipcErrorMessage(err));
          })
        : Promise.reject(new Error('This mod has stopped.')),
    onHostEvent: (event, fn) =>
      live
        ? until(
            host.onModEvent((sent: ModEventPayload) => {
              if (sent.modId === id && sent.event === event) fn(sent.data);
            }),
          )
        : () => {},
  };

  running.set(id, mod);
  preload.start(code, bridge);
  changed();
}

const noticeId = (id: string) => `window-mod-stuck:${id}`;

/** Ends a mod's script. Without `phase` nothing is left of it to show, unless it didn't end cleanly. */
function finish(id: string, mod: Running, phase?: 'failed'): void {
  const problems = mod.stop?.() ?? [];
  mod.stop = null;

  if (problems.length) {
    mod.phase = 'stuck';
    for (const problem of problems) addError(id, mod, problem);
    showNotice({
      id: noticeId(id),
      sticky: true,
      tone: 'warning',
      title: `${mod.name} didn't stop cleanly`,
      lines: ['Some of it may still be running. Reload the window to end it.'],
      actions: [
        {
          label: 'Reload window',
          primary: true,
          onClick: () => window.location.reload(),
        },
      ],
    });
  } else if (phase) mod.phase = phase;
  else running.delete(id);

  changed();
}

/** Nothing starts before the window is loaded again, once a mod didn't stop. */
const isStuck = (id: string) => running.get(id)?.phase === 'stuck';

/** Only what changed since, so a mod isn't called each time the list of mods is made again. */
function tellSettings(mod: Running, next: Settings): void {
  const keys = new Set([...Object.keys(mod.settings), ...Object.keys(next)]);
  if ([...keys].every(key => mod.settings[key] === next[key])) return;
  mod.settings = next;

  try {
    mod.tellSettings?.(next);
  } catch (err) {
    console.error(`${mod.name} didn't take its settings:`, err);
  }
}

async function syncOnce(isCurrent: () => boolean): Promise<void> {
  const wanted = await host.modsWindowList();
  if (!isCurrent()) return;

  if (wanted.length) {
    const reason = (await window.n8nWerkWindowMods?.off()) ?? null;
    if (!isCurrent()) return;

    if (reason) {
      off = reason;
      changed();

      return;
    }
  }

  for (const [id, mod] of running)
    if (!isStuck(id) && !wanted.some(w => w.id === id)) finish(id, mod);

  for (const item of wanted) {
    const before = running.get(item.id);
    if (isStuck(item.id)) continue;

    if (before?.run === item.run) {
      tellSettings(before, item.settings);
      continue;
    }

    // Before the rest is asked for, as it may store something while it stops.
    if (before) finish(item.id, before);
    if (isStuck(item.id)) continue;

    try {
      const code = await host.modsWindowCode(item.id);
      if (!isCurrent()) return;
      // Unless it changed since the list was made: the host says so, and this runs again.
      if (code.run === item.run) startOne(item, code.text, code.storage);
    } catch (err) {
      // It may be gone by now. The others still start.
      console.error(`Couldn't start ${item.name} in the window:`, err);
    }
  }
}

/** Goes up as running them starts and ends, so what was under way for an earlier time gives up. */
let generation = 0;
let active = false;
let queue: Promise<void> = Promise.resolve();
let waiting = false;

/** One at a time, and once more when something changed meanwhile. */
function sync(): void {
  if (waiting) return;
  waiting = true;
  queue = queue
    .then(() => {
      waiting = false;
      const gen = generation;
      if (active) return syncOnce(() => active && gen === generation);
    })
    .catch((err: unknown) =>
      console.error("Couldn't start mods in the window:", err),
    );
}

function stopAll(): void {
  for (const [id, mod] of running) {
    if (isStuck(id)) continue;
    finish(id, mod);
    dismissNotice(noticeId(id));
  }
}

let watching = false;

/** Runs the window scripts of approved mods until the returned function is called. Nothing on the web. */
export function runWindowMods(): () => void {
  if (!window.n8nWerkWindowMods) return () => {};

  if (!watching) {
    watching = true;
    watchPresses();
    announceOpens(url => window.n8nWerkWindowMods?.opens(url));
  }

  generation++;
  active = true;
  const offChanged = host.onModsChanged(sync);
  sync();
  window.addEventListener('pagehide', stopAll);

  return () => {
    active = false;
    offChanged();
    window.removeEventListener('pagehide', stopAll);
    stopAll();
  };
}
