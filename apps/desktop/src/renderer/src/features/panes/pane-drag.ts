import {createContext, type DragEvent, useContext} from 'react';

import type {Edge} from './layout';

// Existing tabs move by id. A drag from outside the strip opens its tab only on drop.
export type Held =
  | string
  | {id: string; open: (pane: string, edge?: Edge) => void};

export interface TabDrag<T = string> {
  start: (tab: T, e: DragEvent) => () => void;
  end: () => void;
}

export const DragContext = createContext<TabDrag<Held> | null>(null);
export const HeldContext = createContext<Held | null>(null);

export function usePaneDrag() {
  return useContext(DragContext);
}
