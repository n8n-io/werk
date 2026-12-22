import type {WorkspaceGroup} from '@n8n-werk/protocol/host-api/types';
import {createContext, type PointerEvent as ReactPointerEvent} from 'react';

interface Item {
  id: string;
  name: string;
}

export const ProjectDropTarget = createContext<string | undefined>(undefined);

export const ProjectDrag = createContext<
  ((e: ReactPointerEvent, item: Item, from: string) => void) | null
>(null);

/** Only provided in plain folders with a second project to move to. */
export const ThreadMoves = createContext<{
  groups: WorkspaceGroup[];
  move: (item: Item, from: string, to: string) => void;
} | null>(null);
