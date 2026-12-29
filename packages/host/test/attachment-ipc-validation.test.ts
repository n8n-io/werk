import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  ATTACHMENT_NAME_ERROR,
  ATTACHMENT_SIZE_ERROR,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_NAME_LENGTH,
} from '@n8n-werk/protocol/host-api/inputs';

import {createHost, isExpectedRpcError} from '../src/index.ts';
import {testEnv} from './host-env.ts';

test('stagePendingFile, stagePendingPage, and saveImage reject invalid inputs with clear messages and no telemetry spam', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'loop-attach-ipc-'));
  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const captured: Array<{err: unknown; method?: unknown}> = [];

  host.context.telemetry.captureError = (err, context) => {
    captured.push({err, method: context?.method});
  };

  try {
    const dispatcher = host.dispatcher(() => ({}) as never);

    // Exact boundary succeeds for stagePendingFile.
    const exactUrl = await dispatcher.call('stagePendingFile', [
      'exact.pdf',
      new Uint8Array(MAX_ATTACHMENT_BYTES),
    ]);

    assert.equal(typeof exactUrl, 'string');

    // 1 byte over limit gives an actionable message, never generic "Invalid input".
    await assert.rejects(
      dispatcher.call('stagePendingFile', [
        'huge.pdf',
        new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
      ]),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, ATTACHMENT_SIZE_ERROR);
        assert.notEqual(err.message, 'Invalid input');

        return true;
      },
    );

    // Overly long file name gives an actionable message.
    await assert.rejects(
      dispatcher.call('stagePendingFile', [
        `${'a'.repeat(MAX_ATTACHMENT_NAME_LENGTH + 1)}.pdf`,
        new Uint8Array(16),
      ]),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, ATTACHMENT_NAME_ERROR);

        return true;
      },
    );

    // Oversized HTML page gives the same clear size message.
    await assert.rejects(
      dispatcher.call('stagePendingPage', [
        'x'.repeat(MAX_ATTACHMENT_BYTES + 1),
      ]),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, ATTACHMENT_SIZE_ERROR);

        return true;
      },
    );

    // Oversized saveImage gives the same clear size message.
    await assert.rejects(
      dispatcher.call('saveImage', [
        'huge.png',
        new Uint8Array(MAX_ATTACHMENT_BYTES + 1),
      ]),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, ATTACHMENT_SIZE_ERROR);

        return true;
      },
    );

    // None of these expected user-input rejections should spam PostHog error tracking.
    assert.deepEqual(captured, []);
  } finally {
    await host.dispose();
  }
});

test('isExpectedRpcError classifies expected attachment rejections and keeps unexpected errors reportable', () => {
  assert.equal(isExpectedRpcError(new Error(ATTACHMENT_SIZE_ERROR)), true);
  assert.equal(isExpectedRpcError(new Error(ATTACHMENT_NAME_ERROR)), true);
  assert.equal(isExpectedRpcError(new Error('video.mov is over 20 MB.')), true);

  assert.equal(
    isExpectedRpcError(
      new Error("Folders can't be attached. Add them to the project instead."),
    ),
    true,
  );

  assert.equal(
    isExpectedRpcError(new Error('notes.txt no longer exists.')),
    true,
  );

  assert.equal(isExpectedRpcError(new Error('EIO: i/o error, read')), false);
  assert.equal(
    isExpectedRpcError(new TypeError('Cannot read properties of undefined')),
    false,
  );
});
