import type {Worktree} from '@n8n-werk/protocol/host-api/types';
import {createContext, type PointerEvent as ReactPointerEvent} from 'react';

export const ProjectDrag = createContext<
  ((e: ReactPointerEvent, tree: Worktree, from: string) => void) | null
>(null);
