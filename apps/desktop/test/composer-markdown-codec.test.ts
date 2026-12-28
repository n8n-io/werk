import assert from 'node:assert/strict';
import test from 'node:test';

import {
  docToSegments,
  pastedTextToDoc,
  pastedTextToSegments,
  segmentsToDoc,
} from '../src/renderer/src/features/composer/composer-markdown-codec';
import {
  type ImageRef,
  type Segment,
  segmentsToText,
} from '../src/renderer/src/features/composer/segments';

const IMAGES: ImageRef[] = [
  {key: 'img-1', preview: 'data:image/png;base64,AAA'},
  {key: 'img-2', preview: 'data:image/png;base64,BBB'},
];

test('empty segments round-trip cleanly', () => {
  const doc = segmentsToDoc([]);
  assert.equal(doc.type, 'doc');
  assert.deepEqual(docToSegments(doc), []);
});

test('plain text and inline formatting round-trip', () => {
  const input: Segment[] = [
    'Hello **bold**, *italic*, ~~strike~~, and `code`!',
  ];

  const doc = segmentsToDoc(input);
  const out = docToSegments(doc);
  assert.equal(
    segmentsToText(out, IMAGES),
    'Hello **bold**, *italic*, ~~strike~~, and `code`!',
  );
});

test('inline image chips, link chips, and mention chips survive round-trip', () => {
  const input: Segment[] = [
    'Check ',
    {image: 'img-1'},
    ' and ',
    {url: 'https://example.com/pr/42'},
    ' with ',
    {mention: {kind: 'file', target: 'src/app.ts', label: 'app.ts'}},
    ' and ',
    {image: 'img-2'},
  ];

  const doc = segmentsToDoc(input);
  const out = docToSegments(doc);
  assert.equal(
    segmentsToText(out, IMAGES),
    'Check [Image 1] and https://example.com/pr/42 with [@app.ts](src/app.ts) and [Image 2]',
  );

  // Ensure chip objects are preserved as typed segments, not flattened to strings
  assert.ok(
    out.some(s => typeof s !== 'string' && 'image' in s && s.image === 'img-1'),
  );

  assert.ok(
    out.some(s => typeof s !== 'string' && 'image' in s && s.image === 'img-2'),
  );

  assert.ok(
    out.some(
      s =>
        typeof s !== 'string' &&
        'url' in s &&
        s.url === 'https://example.com/pr/42',
    ),
  );

  assert.ok(
    out.some(
      s =>
        typeof s !== 'string' &&
        'mention' in s &&
        s.mention.target === 'src/app.ts',
    ),
  );
});

test('bullet lists, nested lists, ordered lists, and task lists round-trip', () => {
  const md = [
    '- first',
    '  - nested',
    '- second',
    '',
    '1. one',
    '2. two',
    '',
    '- [ ] todo',
    '- [x] done',
  ].join('\n');

  const doc = segmentsToDoc([md]);
  const out = segmentsToText(docToSegments(doc));
  assert.equal(out, md);
});

test('headings, blockquotes, fenced code blocks, and horizontal rules round-trip', () => {
  const md = [
    '## Summary',
    '',
    '> Important note',
    '',
    '```ts',
    'const x = 1;',
    '```',
    '',
    '---',
  ].join('\n');

  const doc = segmentsToDoc([md]);
  const out = segmentsToText(docToSegments(doc));
  assert.equal(out, md);
});

test('image chip inside a bullet list item survives round-trip', () => {
  const input: Segment[] = ['- inspect ', {image: 'img-1'}, '\n- fix layout'];
  const doc = segmentsToDoc(input);
  const out = docToSegments(doc);
  assert.equal(
    segmentsToText(out, IMAGES),
    '- inspect [Image 1]\n- fix layout',
  );
});

test('pastedTextToDoc preserves mentions, inline code, lists, blockquotes, links, and attached images', () => {
  const pasted = [
    'Update [@composer-input.tsx](apps/desktop/src/renderer/src/features/composer/composer-input.tsx) to support **Markdown** while keeping inline assets like [Image 1] intact:',
    '',
    '- Format `**bold**`, `*italic*`, `` `code` ``, lists, and blockquotes as you type',
    '- Keep drag-and-drop & paste for inline image chips',
    '- Preserve link chips like https://tiptap.dev/docs/editor/getting-started/overview',
    '',
    '> Shortcuts and Markdown syntax only — no extra formatting toolbar.',
  ].join('\n');

  const doc = pastedTextToDoc(pasted, IMAGES);
  assert.deepEqual(
    (doc.content ?? []).map(b => b.type),
    ['paragraph', 'bulletList', 'blockquote'],
  );

  // Mention, bold, and attached image chip are preserved in the first paragraph.
  const firstPara = doc.content?.[0]?.content ?? [];
  assert.ok(
    firstPara.some(
      n => n.type === 'mentionChip' && n.attrs?.label === 'composer-input.tsx',
    ),
  );

  assert.ok(
    firstPara.some(
      n => n.type === 'imageChip' && n.attrs?.imageKey === 'img-1',
    ),
  );

  // Link inside the third bullet becomes a linkChip.
  const thirdItemPara =
    doc.content?.[1]?.content?.[2]?.content?.[0]?.content ?? [];

  assert.ok(
    thirdItemPara.some(
      n =>
        n.type === 'linkChip' &&
        n.attrs?.url ===
          'https://tiptap.dev/docs/editor/getting-started/overview',
    ),
  );

  // Round-trip back to segments preserves full text without losing [Image 1] or inline code.
  const out = segmentsToText(docToSegments(doc), IMAGES);
  assert.ok(
    out.includes(
      '[@composer-input.tsx](apps/desktop/src/renderer/src/features/composer/composer-input.tsx)',
    ),
  );

  assert.ok(out.includes('[Image 1]'));
  assert.ok(out.includes('`**bold**`'));
  assert.ok(
    out.includes('https://tiptap.dev/docs/editor/getting-started/overview'),
  );

  assert.ok(out.includes('> Shortcuts and Markdown syntax only'));
});

test('pastedTextToDoc keeps [Image 1] as literal text when no image is attached and ignores chips inside code', () => {
  const pasted = [
    'Check [Image 1] and `[@file.ts](src/file.ts)` and `https://example.com`',
    '',
    '```ts',
    'const url = "https://example.com";',
    'const ref = "[@file.ts](src/file.ts)";',
    '```',
  ].join('\n');

  const segs = pastedTextToSegments(pasted, []);
  // Nothing inside code spans or fenced code blocks becomes a chip.
  assert.ok(segs.every(s => typeof s === 'string'));

  const doc = pastedTextToDoc(pasted, []);
  const out = segmentsToText(docToSegments(doc), []);
  assert.ok(out.includes('[Image 1]'));
  assert.ok(out.includes('`[@file.ts](src/file.ts)`'));
  assert.ok(out.includes('const url = "https://example.com";'));
});
