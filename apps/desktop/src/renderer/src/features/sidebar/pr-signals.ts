import type {BranchPr} from '@n8n-werk/protocol/host-api/types';

const STATE_WORD: Record<BranchPr['state'], string> = {
  draft: 'Draft',
  open: 'Open',
  merged: 'Merged',
  closed: 'Closed',
};

const REVIEW_WORD: Record<NonNullable<BranchPr['review']>, string> = {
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

/**
 * The mark's tooltip, one fact per line: state and number, title, review and CI while it's open (with the first failed
 * checks by name), and where a click goes.
 */
export function prTooltipLines(pr: BranchPr): string[] {
  const open = live(pr);
  // A draft isn't asking for review yet.
  const review =
    open &&
    pr.review &&
    !(pr.state === 'draft' && pr.review === 'awaiting') &&
    REVIEW_WORD[pr.review];

  const failed = open ? (pr.failedChecks ?? []) : [];
  const more = (pr.checkCounts?.failed ?? 0) - failed.length;

  return [
    `${STATE_WORD[pr.state]} #${pr.number}`,
    pr.title,
    review,
    open && ciLine(pr),
    ...failed.map(name => `✕ ${name}`),
    open && failed.length > 0 && more > 0 && `and ${more} more failed`,
    'Click to open on GitHub',
  ].filter((line): line is string => !!line);
}
