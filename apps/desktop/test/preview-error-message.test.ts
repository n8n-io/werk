import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  parsePreviewErrorMessage,
  previewErrorMessage,
} from '../src/renderer/src/lib/preview-error-message.ts';

describe('parsePreviewErrorMessage', () => {
  it('parses a preview error with a page label containing parentheses', () => {
    const raw = previewErrorMessage(
      {
        title: 'Clean Bots Overview + In-Rail Bot View & Threads Icon',
        label: 'Bot Selected (In Rail)',
        n: 7,
      },
      "Cannot read properties of undefined (reading 'status')",
    );

    assert.deepEqual(parsePreviewErrorMessage(raw), {
      title: 'Clean Bots Overview + In-Rail Bot View & Threads Icon',
      pageLabel: 'Bot Selected (In Rail)',
      version: 7,
      error: "Cannot read properties of undefined (reading 'status')",
    });
  });

  it('parses a single-page preview error without a label and with a multi-line stack trace', () => {
    const error = [
      'TypeError: Cannot read properties of null (reading "map")',
      '    at Sidebar (app.tsx:42:18)',
      '    at renderWithHooks (react-dom.js:100:12)',
    ].join('\n');

    const raw = previewErrorMessage({title: 'Sidebar', n: 2}, error);

    assert.deepEqual(parsePreviewErrorMessage(raw), {
      title: 'Sidebar',
      version: 2,
      error,
    });
  });

  it('returns null for ordinary user messages', () => {
    assert.equal(
      parsePreviewErrorMessage('The preview "Foo" v1 throws an error:'),
      null,
    );

    assert.equal(
      parsePreviewErrorMessage('Can you fix the preview error?'),
      null,
    );
  });
});
