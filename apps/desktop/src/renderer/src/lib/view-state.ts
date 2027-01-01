import {
  type ViewStateEntries,
  withViewStateEntries,
} from '@n8n-werk/protocol/host-api/view-state';

import {host, HOST_RECONNECTED_EVENT} from './host';
import {ViewStateQueue} from './view-state-queue';

/**
 * What the app was left showing that's worth keeping (drafts, each place's last view, each project's place and side),
 * kept by the host so every window and device sees the same. Loaded once before the app renders, so reads stay
 * synchronous; writes go to the host after `delay`. Pure looks (theme, widths) stay in localStorage.
 */

const values = new Map<string, unknown>();
/** Keys written here and not yet sent: the host's echo of an older value mustn't overwrite them. */
const pending = new Map<string, ReturnType<typeof setTimeout>>();
/** The maps changed here entry by entry, with what the host may not have of them yet. */
const queues = new Map<string, ViewStateQueue>();
const listeners = new Map<string, Set<() => void>>();

/** Set once the old localStorage values were copied in, so a draft cleared since doesn't come back. */
const COPIED = 'copiedFromWindow';

/** Where each value was kept before the host had it. Left in place, so an older build still finds them. */
const LEGACY: Record<string, string> = {
  drafts: 'rokura.drafts',
  placeViews: 'rokura.placeViews',
  projectPlaces: 'rokura.projectPlaces',
};

const LEGACY_SIDE = 'rokura.machineSide.';

function legacyValues(): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  try {
    for (const [key, item] of Object.entries(LEGACY)) {
      const raw = localStorage.getItem(item);
      if (raw) out[key] = JSON.parse(raw) as unknown;
    }

    const sides: Record<string, string> = {};

    for (let i = 0; i < localStorage.length; i++) {
      const item = localStorage.key(i);
      if (item?.startsWith(LEGACY_SIDE))
        sides[item.slice(LEGACY_SIDE.length)] =
          localStorage.getItem(item) ?? 'local';
    }

    if (Object.keys(sides).length) out.machineSides = sides;
  } catch {
    // Unreadable: the app starts as on a new device.
  }

  return out;
}

function emit(key: string) {
  for (const l of listeners.get(key) ?? []) l();
}

function hold(key: string, value: unknown) {
  if (value === undefined || value === null) values.delete(key);
  else values.set(key, value);
}

function send(key: string) {
  clearTimeout(pending.get(key));
  pending.delete(key);
  void host
    .setViewState(key, values.get(key) ?? null)
    .catch((error: unknown) => {
      console.error(`Couldn't keep ${key}:`, error);
    });
}

/** Takes in the host's value for `key`, with what was changed here since still on top. */
function receive(key: string, value: unknown) {
  if (pending.has(key)) return;
  const queue = queues.get(key);
  const next = queue ? withViewStateEntries(value, queue.unsaved) : value;
  if (JSON.stringify(values.get(key) ?? null) === JSON.stringify(next ?? null))
    return;
  hold(key, next);
  emit(key);
}

/** After the connection to the host dropped: sends what couldn't be, and reads what other windows changed. */
async function catchUp(): Promise<void> {
  for (const queue of queues.values()) void queue.send();

  // What's pushed during the read is newer than what the read may give.
  const pushed = new Set<string>();
  const stop = host.onViewStateChanged(({key}) => pushed.add(key));

  try {
    const stored = await host.getViewState();

    for (const key of new Set([...values.keys(), ...Object.keys(stored)]))
      if (!pushed.has(key)) receive(key, stored[key]);
  } finally {
    stop();
  }
}

/** Fetches the host's view state; the app renders after it. Throws if the host could not be reached. */
export async function loadViewState(): Promise<void> {
  const stored = await host.getViewState();

  for (const [key, value] of Object.entries(stored)) values.set(key, value);

  if (!values.has(COPIED)) {
    for (const [key, value] of Object.entries(legacyValues())) {
      if (values.has(key)) continue;
      values.set(key, value);
      send(key);
    }

    values.set(COPIED, true);
    send(COPIED);
  }

  host.onViewStateChanged(({key, value}) => receive(key, value));
}

// Typing just before quitting still reaches the host: the call is posted before the page goes.
globalThis.window?.addEventListener('beforeunload', () => {
  // Deleting the entry being visited is safe in a Map's iteration.
  for (const key of pending.keys()) send(key);
  for (const queue of queues.values()) queue.flush();
});

globalThis.window?.addEventListener(HOST_RECONNECTED_EVENT, () => {
  catchUp().catch((error: unknown) => {
    console.error("Couldn't catch up on view state:", error);
  });
});

export const viewState = {
  get: (key: string): unknown => values.get(key),
  /** Keeps `value` (undefined forgets it), sent to the host after `delay` ms; later sets within it replace it. */
  set(key: string, value: unknown, delay = 0): void {
    hold(key, value);
    clearTimeout(pending.get(key));
    pending.set(
      key,
      setTimeout(() => send(key), delay),
    );
  },
  /**
   * Changes single entries of the map kept under `key` (null forgets one), sent to the host after `delay` ms. For maps
   * several windows change: `set` would put this window's copy of the other entries over what those windows did. Over
   * `max` entries, the ones changed longest ago drop out. A key is changed with this or with `set`, not both.
   */
  update(
    key: string,
    entries: ViewStateEntries,
    {delay = 0, max = Infinity}: {delay?: number; max?: number} = {},
  ): void {
    const next = withViewStateEntries(values.get(key), entries) ?? {};
    const oldest = Object.keys(next).slice(0, -max);
    const dropped = Object.fromEntries(oldest.map(id => [id, null]));
    hold(key, withViewStateEntries(next, dropped));

    let queue = queues.get(key);
    if (!queue) queues.set(key, (queue = new ViewStateQueue(key)));
    queue.add({...entries, ...dropped}, delay);
  },
  /** Called when another window or device changes `key`. */
  subscribe(key: string, listener: () => void): () => void {
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    set.add(listener);

    return () => set.delete(listener);
  },
};
