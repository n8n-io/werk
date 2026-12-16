import {useSyncExternalStore} from 'react';

import {viewState} from '../../lib/view-state';

const KEY = 'botFolds';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());
viewState.subscribe(KEY, emit);

function subscribe(listener: () => void) {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

let previous: unknown;
let folds = new Set<string>();

export function getBotFolds(): ReadonlySet<string> {
  const raw = viewState.get(KEY);

  if (raw !== previous) {
    previous = raw;
    folds = new Set(
      Array.isArray(raw)
        ? raw.filter(
            (id): id is string => typeof id === 'string' && id.length > 0,
          )
        : [],
    );
  }

  return folds;
}

export function setBotFolded(id: string, folded: boolean): void {
  const current = getBotFolds();
  if (folded === current.has(id)) return;
  const next = new Set(current);
  if (folded) next.add(id);
  else next.delete(id);
  viewState.set(KEY, next.size ? [...next] : undefined);
  emit();
}

export function toggleBotFold(id: string): void {
  setBotFolded(id, !getBotFolds().has(id));
}

export function useBotFolds(): readonly [
  ReadonlySet<string>,
  typeof toggleBotFold,
  typeof setBotFolded,
] {
  return [
    useSyncExternalStore(subscribe, getBotFolds),
    toggleBotFold,
    setBotFolded,
  ];
}
