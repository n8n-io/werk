export interface PendingWorkspaceRailClick {
  seq: number;
  workspaceId: string;
  alreadyActive: boolean;
  botsExpanded: boolean;
}

let pending: PendingWorkspaceRailClick | null = null;
let seq = 0;
const listeners = new Set<() => void>();

/** Records a workspace click from the left rail so the sidebar emits telemetry with its settled state. */
export function recordWorkspaceRailClick(
  click: Omit<PendingWorkspaceRailClick, 'seq'>,
): void {
  pending = {...click, seq: ++seq};
  listeners.forEach(listener => listener());
}

export function consumeWorkspaceRailClick(
  workspaceId: string,
  expectedSeq: number,
): PendingWorkspaceRailClick | null {
  if (
    !pending ||
    pending.workspaceId !== workspaceId ||
    pending.seq !== expectedSeq
  ) {
    return null;
  }

  const current = pending;
  pending = null;

  return current;
}

export function clearWorkspaceRailClick(): void {
  if (!pending) return;
  pending = null;
  listeners.forEach(listener => listener());
}

export function getPendingWorkspaceRailClick(): PendingWorkspaceRailClick | null {
  return pending;
}

export function subscribeWorkspaceRailClick(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}
