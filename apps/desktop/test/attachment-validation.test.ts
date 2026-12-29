import assert from 'node:assert/strict';
import {test} from 'node:test';

import {MAX_ATTACHMENTS} from '@n8n-werk/protocol';
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENT_NAME_LENGTH,
} from '@n8n-werk/protocol/host-api/inputs';

import {
  formatFileSize,
  isUnreadableFileError,
  normalizeAttachmentName,
  validateIncomingAttachments,
} from '../src/renderer/src/features/composer/attachment-validation.ts';
import {imageTokensToSegments} from '../src/renderer/src/features/composer/segments.ts';

const MB = 1024 * 1024;

test('normalizeAttachmentName preserves normal names and strips control chars', () => {
  assert.equal(normalizeAttachmentName('report.pdf'), 'report.pdf');
  assert.equal(normalizeAttachmentName('  notes\u0000\n.txt  '), 'notes.txt');
  assert.equal(normalizeAttachmentName('   '), '');
});

test('normalizeAttachmentName truncates overly long names while keeping extension', () => {
  const longStem = 'a'.repeat(MAX_ATTACHMENT_NAME_LENGTH + 100);
  const normalized = normalizeAttachmentName(`${longStem}.pdf`);

  assert.equal(normalized.length, MAX_ATTACHMENT_NAME_LENGTH);
  assert.ok(normalized.endsWith('.pdf'));
});

test('normalizeAttachmentName avoids splitting UTF-16 surrogate pairs at the boundary', () => {
  // Each emoji is 2 UTF-16 code units; 250 emojis + '.png' (4) = 504 > 500.
  const emojis = '😀'.repeat(250);
  const normalized = normalizeAttachmentName(`${emojis}.png`);

  assert.ok(normalized.length <= MAX_ATTACHMENT_NAME_LENGTH);
  assert.ok(normalized.endsWith('.png'));
  const stem = normalized.slice(0, -4);
  const last = stem.charCodeAt(stem.length - 1);
  assert.equal(last >= 0xd800 && last <= 0xdbff, false);
});

test('formatFileSize formats bytes, KB, MB, and GB readably', () => {
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(4096), '4 KB');
  assert.equal(formatFileSize(20 * MB), '20 MB');
  assert.equal(formatFileSize(24.5 * MB), '24.5 MB');
  assert.equal(formatFileSize(1.5 * 1024 * MB), '1.5 GB');
});

test('validateIncomingAttachments accepts files up to exact MAX_ATTACHMENT_BYTES and empty files', () => {
  const files = [
    {name: 'empty.txt', size: 0},
    {name: 'exact.pdf', size: MAX_ATTACHMENT_BYTES},
  ];

  const result = validateIncomingAttachments(files, 0);
  assert.equal(result.accepted.length, 2);
  assert.equal(result.rejected.length, 0);
  assert.equal(result.notice, null);
});

test('validateIncomingAttachments rejects file 1 byte over MAX_ATTACHMENT_BYTES with clear message', () => {
  const files = [{name: 'recording.mp4', size: MAX_ATTACHMENT_BYTES + 1}];
  const result = validateIncomingAttachments(files, 0);

  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.equal(result.rejected[0]?.reason, 'too-large');
  assert.equal(
    result.notice,
    'recording.mp4 is too large (20.1 MB). Files must be under 20 MB.',
  );
});

test('validateIncomingAttachments keeps valid files in multi-file drops and explains skipped ones', () => {
  const files = [
    {name: 'ok.pdf', size: 2 * MB},
    {name: 'huge.mov', size: 35 * MB},
    {name: 'notes.md', size: 1024},
  ];

  const result = validateIncomingAttachments(files, 0);
  assert.deepEqual(
    result.accepted.map(f => f.name),
    ['ok.pdf', 'notes.md'],
  );

  assert.equal(result.rejected.length, 1);
  assert.equal(
    result.notice,
    'huge.mov is too large (35 MB). Files must be under 20 MB.',
  );
});

test('validateIncomingAttachments formats multiple oversized files cleanly', () => {
  const two = validateIncomingAttachments(
    [
      {name: 'a.mov', size: 25 * MB},
      {name: 'b.pdf', size: 30 * MB},
    ],
    0,
  );

  assert.equal(
    two.notice,
    'a.mov and b.pdf are too large. Files must be under 20 MB.',
  );

  const three = validateIncomingAttachments(
    [
      {name: 'a.mov', size: 25 * MB},
      {name: 'b.pdf', size: 30 * MB},
      {name: 'c.zip', size: 40 * MB},
    ],
    0,
  );

  assert.equal(
    three.notice,
    '3 files are too large. Files must be under 20 MB.',
  );
});

test('validateIncomingAttachments rejects directories with helpful guidance', () => {
  const files = [{name: 'src', size: 0}];
  const result = validateIncomingAttachments(files, 0, {
    isDirectory: () => true,
  });

  assert.equal(result.accepted.length, 0);
  assert.equal(
    result.notice,
    "Folders can't be attached. Add them to the project instead.",
  );
});

test('validateIncomingAttachments enforces MAX_ATTACHMENTS without letting oversized files burn slots', () => {
  const files = [
    {name: 'too-big.mp4', size: 50 * MB},
    {name: 'fits.txt', size: 100},
    {name: 'overflow.txt', size: 100},
  ];

  const result = validateIncomingAttachments(files, MAX_ATTACHMENTS - 1);
  assert.deepEqual(
    result.accepted.map(f => f.name),
    ['fits.txt'],
  );

  assert.equal(result.rejected.length, 2);
  assert.equal(
    result.notice,
    `Skipped 2 files: too-big.mp4 is over 20 MB; limit is ${MAX_ATTACHMENTS} files per message.`,
  );
});

test('validateIncomingAttachments reports count limit clearly when already full or overflowing', () => {
  const full = validateIncomingAttachments(
    [{name: 'extra.txt', size: 10}],
    MAX_ATTACHMENTS,
  );

  assert.equal(full.accepted.length, 0);
  assert.equal(
    full.notice,
    `You can attach up to ${MAX_ATTACHMENTS} files per message.`,
  );

  const partial = validateIncomingAttachments(
    [
      {name: 'ten.txt', size: 10},
      {name: 'eleven.txt', size: 10},
      {name: 'twelve.txt', size: 10},
    ],
    MAX_ATTACHMENTS - 1,
  );

  assert.equal(partial.accepted.length, 1);
  assert.equal(
    partial.notice,
    `You can attach up to ${MAX_ATTACHMENTS} files per message. 2 extra files were skipped.`,
  );
});

test('isUnreadableFileError recognizes browser file read DOMExceptions', () => {
  assert.equal(
    isUnreadableFileError(new DOMException('unreadable', 'NotReadableError')),
    true,
  );

  assert.equal(
    isUnreadableFileError(new DOMException('missing', 'NotFoundError')),
    true,
  );

  assert.equal(
    isUnreadableFileError(new Error('Files must be under 20 MB.')),
    false,
  );
});

test('imageTokensToSegments preserves image positions and strips references to rejected images', () => {
  // Image 1 was rejected (null), Image 2 was accepted ('a2'): [Image 1] is stripped, [Image 2] points to a2.
  assert.deepEqual(
    imageTokensToSegments('Compare [Image 1] with [Image 2] please', [
      null,
      'a2',
    ]),
    ['Compare ', ' with ', {image: 'a2'}, ' please'],
  );

  // All images rejected (e.g. draft already had 10 files): [Image 1] is stripped instead of left as plain text.
  assert.deepEqual(imageTokensToSegments('Look at [Image 1]', [null]), [
    'Look at ',
  ]);
});
