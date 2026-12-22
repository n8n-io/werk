import type {BranchPr} from '@n8n-werk/protocol/host-api/types';

export const PR_STATE_WORD: Record<BranchPr['state'], string> = {
  draft: 'Draft',
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

export const PR_REVIEW_WORD: Record<NonNullable<BranchPr['review']>, string> = {
  approved: 'Approved',
  changes: 'Changes requested',
  awaiting: 'Awaiting review',
};

const CHECKS_WORD: Record<NonNullable<BranchPr['checks']>, string> = {
  failure: 'CI failed',
  pending: 'CI running',
  success: 'CI passed',
};

/** What a PR mark shows beside its state's icon. Only an open or draft PR says how review and CI stand. */
export interface PrSignals {
  /** A dot on the icon while CI fails or runs. */
  dot: 'failure' | 'pending' | null;
  approved: boolean;
  changes: boolean;
}

const live = (pr: BranchPr) => pr.state === 'open' || pr.state === 'draft';

export function prSignals(pr: BranchPr): PrSignals {
  const open = live(pr);

  return {
    dot:
      open && (pr.checks === 'failure' || pr.checks === 'pending')
        ? pr.checks
        : null,
    approved: open && pr.review === 'approved',
    changes: open && pr.review === 'changes',
  };
}

/** CI in words: how many checks failed, run, passed and were skipped, or just how it stands when they weren't counted. */
function ciLine(pr: BranchPr): string | undefined {
  const c = pr.checkCounts;
  if (!c) return pr.checks && CHECKS_WORD[pr.checks];

  const parts = [
    c.failed && `${c.failed} failed`,
    c.pending && `${c.pending} running`,
    c.passed && `${c.passed} passed`,
    c.skipped && `${c.skipped} skipped`,
  ].filter(Boolean);

  return parts.length ? `CI: ${parts.join(', ')}` : undefined;
}

/** The review state worth showing for this PR (a draft isn't asking for review yet; finished PRs skip review). */
export function visiblePrReview(
  pr: BranchPr,
): NonNullable<BranchPr['review']> | null {
  if (!live(pr) || !pr.review) return null;
  if (pr.state === 'draft' && pr.review === 'awaiting') return null;

  return pr.review;
}

/**
 * The mark's accessible summary, one fact per line: state and number, title, and review/CI while it's open (with the
 * first failed checks by name).
 */
export function prTooltipLines(pr: BranchPr): string[] {
  const open = live(pr);
  const review = visiblePrReview(pr);

  const failed = open ? (pr.failedChecks ?? []) : [];
  const more = (pr.checkCounts?.failed ?? 0) - failed.length;

  return [
    `${PR_STATE_WORD[pr.state]} #${pr.number}`,
    pr.title,
    review && PR_REVIEW_WORD[review],
    open && ciLine(pr),
    ...failed.map(name => `✕ ${name}`),
    open && failed.length > 0 && more > 0 && `and ${more} more failed`,
  ].filter((line): line is string => !!line);
}
