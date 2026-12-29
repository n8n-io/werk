import assert from 'node:assert/strict';
import {it} from 'node:test';

import {encodeHostError} from '@n8n-werk/protocol/host-api/errors';

import {claudeCliIssue} from '../src/renderer/src/features/onboarding/claude-cli-problem';
import {ipcError, ipcErrorMessage} from '../src/renderer/src/lib/ipc-error';
import {platformUi} from '../src/renderer/src/lib/platform';

it('reads the Claude Code problem from an Electron-wrapped host error', () => {
  const wrapped = new Error(
    `Error invoking remote method 'credential:sign-in-subscription': Error: ${encodeHostError(
      'Claude sign-in failed. Try again.',
      {code: 'claude-cli.login-failed', detail: 'exit 1'},
    )}`,
  );

  assert.equal(ipcErrorMessage(wrapped), 'Claude sign-in failed. Try again.');
  const {message, info} = ipcError(wrapped);
  assert.equal(message, 'Claude sign-in failed. Try again.');
  assert.deepEqual(claudeCliIssue(info), {
    problem: 'login-failed',
    detail: 'exit 1',
  });
});

it('leaves plain errors and unknown codes to the plain alert', () => {
  assert.equal(claudeCliIssue(ipcError(new Error('No models.')).info), null);
  assert.equal(claudeCliIssue({code: 'claude-cli.brand-new'}), null);
  assert.equal(claudeCliIssue({code: 'other'}), null);
});

it('provides OS-appropriate Claude Code install commands across macOS, Linux, and Windows', () => {
  assert.equal(
    platformUi('win32').claudeInstallCommand,
    'irm https://claude.ai/install.ps1 | iex',
  );

  assert.equal(
    platformUi('darwin').claudeInstallCommand,
    'curl -fsSL https://claude.ai/install.sh | bash',
  );

  assert.equal(
    platformUi('linux').claudeInstallCommand,
    'curl -fsSL https://claude.ai/install.sh | bash',
  );
});
