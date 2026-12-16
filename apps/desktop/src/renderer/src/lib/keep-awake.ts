import type {
  KeepAwakeMode,
  KeepAwakeState,
} from '@n8n-loop/protocol/host-api/ipc';
import {useSyncExternalStore} from 'react';

import {local} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';

/** The choices, in the order the rail's coffee menu and Settings → Agent list them. */
export const KEEP_AWAKE_MODES: {
  value: KeepAwakeMode;
  label: string;
  description: string;
}[] = [
  {value: 'off', label: 'Off', description: 'It sleeps as usual.'},
  {
    value: 'agents',
    label: 'While agents work',
    description:
      'Awake while a turn runs in any thread. It can sleep while an agent waits on you.',
  },
  {
    value: 'always',
    label: 'Always',
    description:
      'Awake for as long as the app runs, background commands included.',
  },
];

/**
 * When this computer is kept from sleeping, shared by the rail's coffee button and Settings → Agent. Null on web
 * (where `local()` is absent) and before the first read.
 */
let state: KeepAwakeState | null = null;
const listeners = new Set<() => void>();
let stop: (() => void) | undefined;
/** Bumped on every state update so an older in-flight initial read can't overwrite a newer push or write. */
let generation = 0;
/** Bumped on every `setKeepAwake` call so an earlier write resolving late can't overwrite a newer one. */
let latestWrite = 0;

function apply(next: KeepAwakeState) {
  generation++;
  state = next;
  listeners.forEach(l => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  if (!stop) {
    const api = local();

    if (api) {
      const readAt = generation;
      stop = api.onKeepAwakeChanged(apply);
      void api
        .keepAwake()
        .then(next => {
          if (stop && generation === readAt) apply(next);
        })
        .catch(() => {});
    }
  }

  return () => {
    listeners.delete(listener);

    if (!listeners.size) {
      stop?.();
      stop = undefined;
    }
  };
}

const snapshot = () => state;

/** The keep-awake choice and whether it's keeping the computer awake now, kept live via `keepAwakeChanged`. */
export function useKeepAwake(): KeepAwakeState | null {
  return useSyncExternalStore(subscribe, snapshot);
}

export function setKeepAwake(mode: KeepAwakeMode): void {
  const writeId = ++latestWrite;
  void local()
    ?.setKeepAwake(mode)
    .then(next => {
      if (writeId === latestWrite) apply(next);
    })
    .catch(err => notify(ipcErrorMessage(err), 'error'));
}
