import type {Checkout, Place} from '@n8n-werk/protocol/host-api/inputs';

/** Identifies one checkout (project, worktree, placement) for per-checkout state; null when there is none. */
export function checkoutKeyOf(
  place: Place | undefined,
  at: Checkout | string | null,
): string | null {
  if (place) {
    return `${place.projectId}:${place.worktreeId ?? ''}:${place.placement ?? ''}`;
  }

  if (!at) return null;
  if (typeof at === 'string') return at;

  return `${at.projectId}:${at.worktreeId ?? ''}`;
}

/** Storage key for the compare base picked in the Changes panel, one per checkout. */
export function sourceControlBaseKey(checkoutKey: string | null): string {
  return `sourceControlBase:${checkoutKey ?? ''}`;
}
