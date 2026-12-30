import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  activePullError,
  autoPullNoticeMessage,
  blockedPullTooltip,
  DAY_MS,
  deriveStaleBranchView,
  formatStaleAge,
  HOUR_MS,
  pullActionLabel,
  shouldShowStaleBranchTab,
  type StaleBranchStatus,
  WEEK_MS,
} from '../src/renderer/src/features/composer/stale-branch-logic.ts';

function makeStatus(
  overrides: Partial<StaleBranchStatus['current']> & {
    branch?: string | null;
    defaultBranch?: string | null;
  } = {},
): StaleBranchStatus {
  const {branch = 'main', defaultBranch = 'main', ...current} = overrides;

  return {
    branch,
    defaultBranch,
    current: {
      dirty: 0,
      unpushed: 0,
      upstreamBehind: 9,
      headCommitAt: Date.now() - 3 * HOUR_MS,
      conflicts: 0,
      unfinished: false,
      ...current,
    } as StaleBranchStatus['current'],
  };
}

test('formatStaleAge hides under 1h and formats hours, days, and weeks', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatStaleAge(undefined, now), null);
  assert.equal(formatStaleAge(now - 59 * 60_000, now), null);
  assert.equal(formatStaleAge(now - HOUR_MS, now), '1h old');
  assert.equal(formatStaleAge(now - 5 * HOUR_MS, now), '5h old');
  assert.equal(formatStaleAge(now - DAY_MS, now), '1d old');
  assert.equal(formatStaleAge(now - 13 * DAY_MS, now), '13d old');
  assert.equal(formatStaleAge(now - 2 * WEEK_MS, now), '2w old');
});

test('deriveStaleBranchView ignores behind/age when off the default branch', () => {
  const view = deriveStaleBranchView(
    makeStatus({branch: 'feat/x', defaultBranch: 'main', upstreamBehind: 12}),
    false,
    null,
  );

  assert.equal(view.onDefault, false);
  assert.equal(view.behind, 0);
  assert.equal(view.age, null);
});

test('deriveStaleBranchView prioritizes blocked notes and auto-pull notes', () => {
  const rebase = deriveStaleBranchView(
    makeStatus({conflicts: 2, unfinished: true}),
    true,
    'rebase',
  );

  assert.equal(rebase.blocked, true);
  assert.equal(rebase.blockedNote, 'rebase in progress');
  assert.equal(rebase.dirty, true);
  assert.equal(rebase.autoPullNote, 'uncommitted changes');

  const conflictsOnly = deriveStaleBranchView(
    makeStatus({conflicts: 1, unfinished: false}),
    false,
    null,
  );

  assert.equal(conflictsOnly.blocked, true);
  assert.equal(conflictsOnly.blockedNote, 'unresolved conflicts');
  assert.equal(conflictsOnly.autoPullNote, null);

  const unfinishedNoOp = deriveStaleBranchView(
    makeStatus({conflicts: 0, unfinished: true}),
    false,
    null,
  );

  assert.equal(unfinishedNoOp.blocked, true);
  assert.equal(unfinishedNoOp.blockedNote, 'merge or rebase in progress');

  const divergedAutoPull = deriveStaleBranchView(
    makeStatus({dirty: 0, unpushed: 3}),
    true,
    null,
  );

  assert.equal(divergedAutoPull.blocked, false);
  assert.equal(divergedAutoPull.diverged, true);
  assert.equal(divergedAutoPull.autoPullNote, 'unpushed commits');
});

test('shouldShowStaleBranchTab hides when snoozed, up to date, off default, or auto-pull will handle it', () => {
  const base = {
    workspaceId: 'p1',
    key: 'local:p1',
    branch: 'main',
    onDefault: true,
    behind: 5,
    snoozed: false,
    pullQueued: false,
    autoPull: false,
    busy: false,
    dirty: false,
    diverged: false,
    hasActiveFeedback: false,
    hasError: false,
  };

  assert.equal(shouldShowStaleBranchTab(base), true);
  assert.equal(shouldShowStaleBranchTab({...base, snoozed: true}), false);
  assert.equal(
    shouldShowStaleBranchTab({...base, behind: 0, hasError: true}),
    false,
  );

  assert.equal(
    shouldShowStaleBranchTab({...base, onDefault: false, hasError: true}),
    false,
  );

  assert.equal(
    shouldShowStaleBranchTab({...base, behind: 0, hasActiveFeedback: true}),
    true,
  );

  assert.equal(shouldShowStaleBranchTab({...base, pullQueued: true}), false);
  assert.equal(
    shouldShowStaleBranchTab({...base, pullQueued: true, hasError: true}),
    true,
  );

  assert.equal(
    shouldShowStaleBranchTab({...base, autoPull: true, busy: true}),
    false,
  );

  assert.equal(
    shouldShowStaleBranchTab({
      ...base,
      autoPull: true,
      busy: true,
      dirty: true,
    }),
    true,
  );

  assert.equal(
    shouldShowStaleBranchTab({
      ...base,
      autoPull: true,
      busy: true,
      diverged: true,
    }),
    true,
  );
});

test('activePullError drops errors when switching project, branch, or behind count', () => {
  const err = {
    key: 'local:p1',
    branch: 'main',
    behind: 9,
    message: 'cannot fast-forward',
  };

  assert.equal(
    activePullError(err, {
      key: 'local:p1',
      branch: 'main',
      onDefault: true,
      behind: 9,
    }),
    'cannot fast-forward',
  );

  assert.equal(
    activePullError(err, {
      key: 'local:p1',
      branch: 'main',
      onDefault: true,
      behind: 0,
    }),
    null,
  );

  assert.equal(
    activePullError(err, {
      key: 'local:p1',
      branch: 'main',
      onDefault: true,
      behind: 4,
    }),
    null,
  );

  assert.equal(
    activePullError(err, {
      key: 'local:p1',
      branch: 'feat/x',
      onDefault: false,
      behind: 9,
    }),
    null,
  );

  assert.equal(
    activePullError(err, {
      key: 'local:p2',
      branch: 'main',
      onDefault: true,
      behind: 9,
    }),
    null,
  );
});

test('pullActionLabel and blockedPullTooltip cover singular, plural, pulling, retry, and blocked copy', () => {
  assert.equal(
    pullActionLabel({
      branch: 'main',
      behind: 1,
      pulling: false,
      hasError: false,
    }),
    'Pull 1 commit',
  );

  assert.equal(
    pullActionLabel({
      branch: 'main',
      behind: 9,
      pulling: false,
      hasError: false,
    }),
    'Pull 9 commits',
  );

  assert.equal(
    pullActionLabel({
      branch: 'main',
      behind: 9,
      pulling: false,
      hasError: true,
    }),
    'Retry pulling 9 commits',
  );

  assert.equal(
    pullActionLabel({
      branch: 'main',
      behind: 0,
      pulling: false,
      hasError: true,
    }),
    'Retry pulling main',
  );

  assert.equal(
    pullActionLabel({
      branch: 'main',
      behind: 9,
      pulling: true,
      hasError: false,
    }),
    'Pulling main…',
  );

  assert.equal(
    blockedPullTooltip('rebase'),
    'Finish or abort the rebase first',
  );

  assert.equal(blockedPullTooltip('merge'), 'Finish or abort the merge first');
  assert.equal(blockedPullTooltip(null), 'Resolve the conflicts first');
});

test('autoPullNoticeMessage explains when main will update', () => {
  assert.equal(
    autoPullNoticeMessage('main', false, true, false),
    'Auto-pull enabled. main will update once changes are committed.',
  );

  assert.equal(
    autoPullNoticeMessage('main', false, false, true),
    'Auto-pull enabled. main will update once commits are pushed.',
  );

  assert.equal(
    autoPullNoticeMessage('main', true, false, false),
    'Auto-pull enabled. main will update once this thread finishes.',
  );

  assert.equal(
    autoPullNoticeMessage('main', false, false, false),
    'Auto-pull enabled for main.',
  );
});
