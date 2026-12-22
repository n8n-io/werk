import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  fixGitErrorPrompt,
  parseGitErrorFixPrompt,
  summarizeGitError,
} from '../src/renderer/src/features/changes/git-error-summary.ts';

test('summarizes lint-staged + oxlint pre-commit hook failure concisely', () => {
  const raw = [
    '→ Backing up original state...',
    '✔ Done backing up original state (18e652f5)!',
    '→ Running tasks for staged files...',
    '✖ Failed to run tasks for staged files!',
    '✖ oxlint --fix --no-error-on-unmatched-pattern:',
    '  ! typescript(no-non-null-assertion): Forbidden non-null assertion.',
    '   ╭─[packages/core/test/session/images.test.ts:375:33]',
    '  ! typescript(no-non-null-assertion): Forbidden non-null assertion.',
    '   ╭─[packages/host/test/pg-multi-host.test.ts:56:22]',
    '  ! typescript(no-non-null-assertion): Forbidden non-null assertion.',
    '   ╭─[packages/host/test/pg-multi-host.test.ts:81:9]',
  ].join('\n');

  assert.deepEqual(summarizeGitError({action: 'commit', message: raw}), {
    title: 'Pre-commit hook failed',
    summary: 'oxlint failed · 3 errors in 2 files',
    hasDetails: true,
  });
});

test('summarizes push rejection with actionable guidance', () => {
  const raw = [
    'To github.com:n8n-io/rokura.git',
    ' ! [rejected] main -> main (fetch first)',
    "error: failed to push some refs to 'github.com:n8n-io/rokura.git'",
  ].join('\n');

  assert.deepEqual(summarizeGitError({action: 'push', message: raw}), {
    title: 'Push rejected',
    summary:
      'Remote has commits you do not have locally. Pull first, then push.',
    hasDetails: true,
  });
});

test('keeps short single-line errors compact without an expandable details drawer', () => {
  assert.deepEqual(
    summarizeGitError({
      action: 'commit',
      message: 'Nothing staged to commit.',
    }),
    {
      title: 'Commit failed',
      summary: 'Nothing staged to commit.',
      hasDetails: false,
    },
  );
});

test('strips fatal/error prefix for generic git errors', () => {
  assert.deepEqual(
    summarizeGitError({
      action: 'pull',
      message: 'fatal: refusing to merge unrelated histories',
    }),
    {
      title: 'Pull failed',
      summary: 'refusing to merge unrelated histories',
      hasDetails: false,
    },
  );
});

test('fixGitErrorPrompt includes the title, action and full raw output', () => {
  const prompt = fixGitErrorPrompt({
    action: 'commit',
    message: 'pre-commit failed\nerror details',
  });

  assert.match(prompt, /Pre-commit hook failed/);
  assert.match(prompt, /git commit/);
  assert.match(prompt, /pre-commit failed\nerror details/);
});

test('parseGitErrorFixPrompt round-trips fixGitErrorPrompt output', () => {
  const error = {
    action: 'push' as const,
    message: [
      'To github.com:n8n-io/loop.git',
      ' ! [rejected]        HEAD -> chore/mcp-sdk-2-6 (non-fast-forward)',
      "error: failed to push some refs to 'github.com:n8n-io/loop.git'",
    ].join('\n'),
  };

  assert.deepEqual(parseGitErrorFixPrompt(fixGitErrorPrompt(error)), error);
});

test('parseGitErrorFixPrompt returns null for ordinary user messages', () => {
  assert.equal(
    parseGitErrorFixPrompt('Push rejected. Please help me fix it.'),
    null,
  );

  assert.equal(
    parseGitErrorFixPrompt(
      'Push rejected. Please fix the underlying issue so this git rebase succeeds:\n\n```\nerr\n```',
    ),
    null,
  );
});
