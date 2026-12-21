export const UNEXPECTED_SIGN_OUT_EVENT = 'n8n-werk:unexpected-sign-out';

export interface UnexpectedSignOutDetail {
  reason: string;
  email?: string;
  provider?: 'google' | 'local' | 'pairing';
}

let explicitSignOut = false;
let pendingNotice: UnexpectedSignOutDetail | null = null;

/** Marks that the user initiated sign-out so in-flight 401s do not show the unexpected sign-out popup. */
export function markExplicitWebSignOut(): void {
  explicitSignOut = true;
}

export function isExplicitWebSignOut(): boolean {
  return explicitSignOut;
}

/** Notifies the web renderer that the active session was ended unexpectedly. */
export function emitUnexpectedWebSignOut(
  detail: UnexpectedSignOutDetail,
): void {
  if (explicitSignOut) return;
  pendingNotice = detail;
  window.dispatchEvent(new CustomEvent(UNEXPECTED_SIGN_OUT_EVENT, {detail}));
}

export function getPendingWebSignOut(): UnexpectedSignOutDetail | null {
  return pendingNotice;
}

export function clearPendingWebSignOut(): void {
  pendingNotice = null;
}
