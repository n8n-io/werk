import assert from 'node:assert/strict';
import {test} from 'node:test';

import {linkTarget} from '../src/renderer/src/components/link-target.ts';

test('a web link copies its address, not its text, and opens in the browser', () => {
  assert.deepEqual(linkTarget('https://example.com/releases/v2?ref=loop'), {
    copy: 'https://example.com/releases/v2?ref=loop',
    copyLabel: 'Copy link',
    open: {kind: 'web', url: 'https://example.com/releases/v2?ref=loop'},
  });
});

test('a thread link copies its loop:// or werk:// address and opens the thread here', () => {
  assert.deepEqual(linkTarget('loop://thread/abc-123'), {
    copy: 'loop://thread/abc-123',
    copyLabel: 'Copy link',
    open: {kind: 'thread', id: 'abc-123'},
  });

  assert.deepEqual(linkTarget('werk://thread/abc-123'), {
    copy: 'werk://thread/abc-123',
    copyLabel: 'Copy link',
    open: {kind: 'thread', id: 'abc-123'},
  });
});

test('a scratchpad link copies its address and opens Scratchpad at the pad and key', () => {
  assert.deepEqual(
    linkTarget('werk://scratchpad/status-ledger/2026-12-28%3Arelease'),
    {
      copy: 'werk://scratchpad/status-ledger/2026-12-28%3Arelease',
      copyLabel: 'Copy link',
      open: {
        kind: 'scratchpad',
        padId: 'status-ledger',
        key: '2026-12-28:release',
      },
    },
  );

  assert.deepEqual(linkTarget('loop://scratchpad/trace-audit'), {
    copy: 'loop://scratchpad/trace-audit',
    copyLabel: 'Copy link',
    open: {kind: 'scratchpad', padId: 'trace-audit'},
  });
});

test('a mail link copies the address alone', () => {
  assert.deepEqual(linkTarget('mailto:ana%40example.com?subject=Hi'), {
    copy: 'ana@example.com',
    copyLabel: 'Copy email address',
  });
});

test('another scheme copies as written, with nothing to open', () => {
  assert.deepEqual(linkTarget('tel:+351910000000'), {
    copy: 'tel:+351910000000',
    copyLabel: 'Copy link',
  });
});

test('a link within the page, or with no address, gets no menu', () => {
  assert.equal(linkTarget('#usage'), null);
  assert.equal(linkTarget(''), null);
  assert.equal(linkTarget(undefined), null);
});
