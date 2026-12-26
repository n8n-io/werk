import assert from 'node:assert/strict';
import {existsSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PassThrough, Writable} from 'node:stream';
import {test} from 'node:test';

import {WERK_PRIVACY_URL, WERK_TERMS_URL} from '@n8n-werk/protocol/constants';

import {acceptTermsOnFirstRun} from '../src/first-run.ts';

function capture() {
  let text = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      text += String(chunk);
      cb();
    },
  });

  return {stream, getText: () => text};
}

test('shows both legal lines on first run, continues on Enter, and skips on second run', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-cli-terms-'));
  const stdin = Object.assign(new PassThrough(), {isTTY: true});
  const stdout = capture();

  const pending = acceptTermsOnFirstRun(dir, {stdin, stdout: stdout.stream});
  stdin.end('\n');

  assert.equal(await pending, true);
  assert.match(
    stdout.getText(),
    new RegExp(WERK_TERMS_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );

  assert.match(
    stdout.getText(),
    new RegExp(WERK_PRIVACY_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
  );

  assert.match(
    stdout.getText(),
    /By pressing Enter, you agree to the n8n Werk Terms of Use/,
  );

  assert.match(
    stdout.getText(),
    /Werk shares usage data and crash reports with n8n to improve the app\. You can turn this off in Settings\./,
  );

  assert.equal(existsSync(join(dir, 'cli-terms-accepted')), true);

  // Second run skips immediately without prompting.
  const stdout2 = capture();
  const stdin2 = Object.assign(new PassThrough(), {isTTY: true});
  assert.equal(
    await acceptTermsOnFirstRun(dir, {stdin: stdin2, stdout: stdout2.stream}),
    true,
  );

  assert.equal(stdout2.getText(), '');
});

test('does not persist acceptance when the user aborts before pressing Enter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-cli-terms-abort-'));
  const stdin = Object.assign(new PassThrough(), {isTTY: true});
  const stdout = capture();

  const pending = acceptTermsOnFirstRun(dir, {stdin, stdout: stdout.stream});
  stdin.end();

  assert.equal(await pending, false);
  assert.equal(existsSync(join(dir, 'cli-terms-accepted')), false);
});
