import type {Placement} from '@n8n-werk/protocol/host-api/types';
import {useCallback, useSyncExternalStore} from 'react';

import {viewState} from '@/lib/view-state';

/**
 * Which machine each project shows in the sidebar, this computer's places or Cloud's, and whether it has a Cloud to
 * switch to. Shared by the project's row, where the switch is, and its places below, which know whether Cloud exists.
 * The side is remembered per project.
 */
const sides = new Map<string, Placement>();
const switchable = new Map<string, boolean>();
// Listeners per project, so one project's change doesn't make every project's hooks check again.
const listeners = new Map<string, Set<() => void>>();

/** Each project's side, in the host's view state. */
const KEY = 'machineSides';

const stored = (): Record<string, Placement> => {
  const value = viewState.get(KEY);

  return typeof value === 'object' && value !== null
    ? {...(value as Record<string, Placement>)}
    : {};
};

const emit = (projectId: string) => listeners.get(projectId)?.forEach(l => l());

const subscribers = new Map<string, (l: () => void) => () => void>();

/** A stable subscribe function per project, as useSyncExternalStore resubscribes when it changes. */
function subscribeTo(projectId: string) {
  let subscribe = subscribers.get(projectId);

  if (!subscribe) {
    subscribe = (l: () => void) => {
      let set = listeners.get(projectId);
      if (!set) listeners.set(projectId, (set = new Set()));
      set.add(l);

      return () => {
        set.delete(l);
      };
    };

    subscribers.set(projectId, subscribe);
  }

  return subscribe;
}

/** The side remembered for the project. Whether Cloud is shown at all is the `cloud` feature flag's call, not this. */
function getSide(projectId: string): Placement {
  let side = sides.get(projectId);

  if (!side) {
    side = stored()[projectId] === 'cloud' ? 'cloud' : 'local';
    sides.set(projectId, side);
  }

  return side;
}

function setSide(projectId: string, side: Placement) {
  if (getSide(projectId) === side) return;
  sides.set(projectId, side);
  viewState.set(KEY, {...stored(), [projectId]: side});
  emit(projectId);
}

// Another window or device switched a side: projects read theirs again.
viewState.subscribe(KEY, () => {
  const ids = [...sides.keys()];
  sides.clear();
  for (const id of ids) emit(id);
});

/** Called by the project's places once they know whether it has a Cloud (it needs a git repository). */
export function setSwitchable(projectId: string, value: boolean): void {
  if ((switchable.get(projectId) ?? false) === value) return;
  switchable.set(projectId, value);
  emit(projectId);
}

export function useMachineSide(
  projectId: string,
): readonly [Placement, (side: Placement) => void] {
  const side = useSyncExternalStore(subscribeTo(projectId), () =>
    getSide(projectId),
  );

  const set = useCallback(
    (next: Placement) => setSide(projectId, next),
    [projectId],
  );

  return [side, set] as const;
}

export function useSwitchable(projectId: string): boolean {
  return useSyncExternalStore(
    subscribeTo(projectId),
    () => switchable.get(projectId) ?? false,
  );
}
