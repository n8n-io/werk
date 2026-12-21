import {
  type CheckRun,
  ChecksView,
  type PrThread,
} from '@n8n-werk/protocol/host-api/checks';

const storageKey = (checkout: string) => `rokura.checks.${checkout}`;

/**
 * The checkout's last Checks view, kept in localStorage so the tab shows it at once, even after a restart, while a
 * fresh one loads. One saved by an older version that no longer fits the view is dropped rather than shown.
 */
export function savedChecks(checkout: string | null): ChecksView | null {
  if (!checkout) return null;

  try {
    const raw = localStorage.getItem(storageKey(checkout));
    const view = raw === null ? null : ChecksView.safeParse(JSON.parse(raw));

    return view?.success ? view.data : null;
  } catch {
    return null;
  }
}

// shortcut: one entry per checkout ever opened, never cleaned up; prune removed worktrees' entries if storage grows.
export function saveChecks(checkout: string, view: ChecksView): void {
  try {
    localStorage.setItem(storageKey(checkout), JSON.stringify(view));
  } catch {
    // A full or unavailable storage only costs the head start next time.
  }
}

/** "N failing · N pending · N passing", skipping zero parts, for the checks summary line. */
export function checksSummary(checks: readonly CheckRun[]): string {
  const failing = checks.filter(c => c.bucket === 'fail').length;
  const pending = checks.filter(c => c.bucket === 'pending').length;
  const passing = checks.filter(c => c.bucket === 'pass').length;

  return [
    failing > 0 && `${failing} failing`,
    pending > 0 && `${pending} pending`,
    passing > 0 && `${passing} passing`,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Prompt sent to the agent when the user asks it to fix a failing CI check. */
export function fixCheckPrompt(check: CheckRun): string {
  const name = check.workflow
    ? `${check.workflow} / ${check.name}`
    : check.name;

  return check.link
    ? `The CI check "${name}" is failing (${check.link}). Check the failure logs and fix it.`
    : `The CI check "${name}" is failing. Check the failure logs and fix it.`;
}

export const THREAD_FILTERS = ['unresolved', 'resolved', 'all'] as const;
export type ThreadFilter = (typeof THREAD_FILTERS)[number];

/** Whether a review thread passes the Unresolved/Resolved/All filter. */
export function matchesThreadFilter(
  filter: ThreadFilter,
  thread: Pick<PrThread, 'resolved'>,
): boolean {
  if (filter === 'all') return true;

  return filter === 'resolved' ? thread.resolved : !thread.resolved;
}
