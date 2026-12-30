import {useSyncExternalStore} from 'react';

import type {Edge} from '../features/panes/layout';
import {viewState} from './view-state';

/** Where a newly created tab opens: inside the current pane or in a split on one of its edges. */
export type NewTabPlacement = 'tab' | Edge;

/** Create actions in the pane + menu that remember their default placement. */
export type NewTabItemKind = 'terminal' | 'browser' | 'explorer' | 'artifact';

export type NewTabPlacements = Readonly<
  Record<NewTabItemKind, NewTabPlacement>
>;

export const DEFAULT_NEW_TAB_PLACEMENTS: NewTabPlacements = Object.freeze({
  terminal: 'tab',
  browser: 'tab',
  explorer: 'tab',
  artifact: 'tab',
});

const VIEW_STATE_KEY = 'newTabPlacement';
const UNSET = Symbol('unset');

const KINDS: readonly NewTabItemKind[] = [
  'terminal',
  'browser',
  'explorer',
  'artifact',
];

export function isNewTabPlacement(value: unknown): value is NewTabPlacement {
  return (
    value === 'tab' ||
    value === 'right' ||
    value === 'bottom' ||
    value === 'left' ||
    value === 'top'
  );
}

export function parseNewTabPlacements(value: unknown): NewTabPlacements {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return DEFAULT_NEW_TAB_PLACEMENTS;
  }

  const record = value as Record<string, unknown>;
  let changed = false;
  const next: Record<NewTabItemKind, NewTabPlacement> = {
    ...DEFAULT_NEW_TAB_PLACEMENTS,
  };

  for (const kind of KINDS) {
    const raw = record[kind];

    if (isNewTabPlacement(raw) && raw !== next[kind]) {
      next[kind] = raw;
      changed = true;
    }
  }

  return changed ? Object.freeze(next) : DEFAULT_NEW_TAB_PLACEMENTS;
}

let cachedRaw: unknown = UNSET;
let cache: NewTabPlacements = DEFAULT_NEW_TAB_PLACEMENTS;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function readAll(): NewTabPlacements {
  const raw = viewState.get(VIEW_STATE_KEY);
  if (raw === cachedRaw) return cache;
  cachedRaw = raw;
  cache = parseNewTabPlacements(raw);

  return cache;
}

// Another window or device changed a default placement: re-read and notify subscribers.
viewState.subscribe(VIEW_STATE_KEY, () => {
  cachedRaw = UNSET;
  emit();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

export function getNewTabPlacements(): NewTabPlacements {
  return readAll();
}

export function getNewTabPlacement(kind: NewTabItemKind): NewTabPlacement {
  return readAll()[kind];
}

export function setNewTabPlacement(
  kind: NewTabItemKind,
  placement: NewTabPlacement,
): void {
  const current = readAll();
  if (current[kind] === placement) return;
  const next: NewTabPlacements = Object.freeze({...current, [kind]: placement});
  cachedRaw = next;
  cache = next;
  viewState.set(VIEW_STATE_KEY, next);
  emit();
}

/** The user's remembered default placement for each item in the pane + menu, synced across windows. */
export function useNewTabPlacements(): NewTabPlacements {
  return useSyncExternalStore(subscribe, getNewTabPlacements);
}
