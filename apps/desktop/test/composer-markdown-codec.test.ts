import assert from 'node:assert/strict';
import test from 'node:test';

import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import {
  Extension,
  getSchema,
  type JSONContent,
  Node as TiptapNode,
} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

import {
  docToSegments,
  pastedTextToDoc,
  pastedTextToSegments,
  plainTextToDoc,
  segmentsToDoc,
} from '../src/renderer/src/features/composer/composer-markdown-codec';
import {
  type ImageRef,
  type Segment,
  segmentsToText,
} from '../src/renderer/src/features/composer/segments';
import {codeBlockClipboardHtml} from '../src/renderer/src/lib/clipboard';

const IMAGES: ImageRef[] = [
  {key: 'img-1', preview: 'data:image/png;base64,AAA'},
  {key: 'img-2', preview: 'data:image/png;base64,BBB'},
];

const chipNode = (name: string) =>
  TiptapNode.create({
    name,
    group: 'inline',
    inline: true,
    atom: true,
    addAttributes() {
      if (name === 'imageChip') return {imageKey: {default: ''}};
      if (name === 'linkChip') return {url: {default: ''}};

      return {
        kind: {default: 'file'},
        target: {default: ''},
        label: {default: ''},
      };
    },
  });

/** Real ProseMirror schema matching `ComposerInput`'s TipTap extensions. */
const COMPOSER_SCHEMA = getSchema([
  StarterKit.configure({
    heading: {levels: [1, 2, 3]},
    dropcursor: false,
    gapcursor: false,
  }),
  TaskList,
  TaskItem.configure({nested: true}),
  Extension.create({
    name: 'literalParagraphAttr',
    addGlobalAttributes() {
      return [
        {
          types: ['paragraph'],
          attributes: {
            literal: {default: false, rendered: false},
          },
        },
      ];
    },
  }),
  chipNode('imageChip'),
  chipNode('linkChip'),
  chipNode('mentionChip'),
]);

function assertValidComposerDoc(doc: JSONContent) {
  const pmDoc = COMPOSER_SCHEMA.nodeFromJSON(doc);
  pmDoc.check();

  return pmDoc;
}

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

test('single line breaks and separate paragraphs survive round-trip without collapsing', () => {
  const singleBreak = 'one\ntwo';
  const doc1 = pastedTextToDoc(singleBreak);
  assert.equal(segmentsToText(docToSegments(doc1)), singleBreak);

  const twoParas = 'first paragraph\n\nsecond paragraph';
  const doc2 = segmentsToDoc([twoParas]);
  assert.equal(doc2.content?.length, 2);
  assert.equal(segmentsToText(docToSegments(doc2)), twoParas);
  // Reloading the serialized output keeps both paragraphs separate.
  const doc2Reload = segmentsToDoc(docToSegments(doc2));
  assert.equal(doc2Reload.content?.length, 2);
});

test('labeled Markdown links, YAML frontmatter, and Markdown images are preserved on paste', () => {
  const labeledLink = pastedTextToDoc('Read [docs](https://example.com)');
  assert.equal(
    segmentsToText(docToSegments(labeledLink)),
    'Read [docs](https://example.com)',
  );

  const withFrontmatter = pastedTextToDoc('---\nname: example\n---\n\nBody');
  const fmOut = segmentsToText(docToSegments(withFrontmatter));
  assert.ok(fmOut.includes('---\nname: example\n---'));
  assert.ok(fmOut.includes('Body'));

  const inlineImg = pastedTextToDoc('See ![diagram](diagram.png)');
  assert.equal(
    segmentsToText(docToSegments(inlineImg)),
    'See ![diagram](diagram.png)',
  );

  const blockImg = pastedTextToDoc('![diagram](diagram.png)');
  assert.equal(blockImg.content?.[0]?.type, 'paragraph');
  assert.equal(
    segmentsToText(docToSegments(blockImg)),
    '![diagram](diagram.png)',
  );
});

test('bold formatting around a pasted URL does not become part of the URL chip', () => {
  const doc = pastedTextToDoc('See **https://example.com**');
  const para = doc.content?.[0]?.content ?? [];
  const chip = para.find(n => n.type === 'linkChip');
  assert.equal(chip?.attrs?.url, 'https://example.com');
  assert.equal(segmentsToText(docToSegments(doc)), 'See https://example.com');
});

test('pasted URLs containing double underscores keep their full destination', () => {
  const url = 'https://github.com/org/repo/blob/main/__init__.py';
  const doc = pastedTextToDoc(`Review ${url}`);
  const para = doc.content?.[0]?.content ?? [];
  const chip = para.find(n => n.type === 'linkChip');
  assert.equal(chip?.attrs?.url, url);
  assert.equal(segmentsToText(docToSegments(doc)), `Review ${url}`);
});

test('bold formatting around a pasted URL followed by punctuation keeps clean destination', () => {
  const doc = pastedTextToDoc('See **https://example.com**.');
  const para = doc.content?.[0]?.content ?? [];
  const chip = para.find(n => n.type === 'linkChip');
  assert.equal(chip?.attrs?.url, 'https://example.com');
  assert.equal(segmentsToText(docToSegments(doc)), 'See https://example.com.');
});

test('pasting a Markdown link whose label is a URL preserves a clean link chip', () => {
  const doc = pastedTextToDoc('[https://example.com](https://example.com)');
  const para = doc.content?.[0]?.content ?? [];
  const chip = para.find(n => n.type === 'linkChip');
  assert.equal(chip?.attrs?.url, 'https://example.com');
  assert.equal(segmentsToText(docToSegments(doc)), 'https://example.com');
});

test('pasting a quoted fenced code block keeps URLs literal without placeholders', () => {
  const md = '> ~~~\n> curl https://example.com/api\n> ~~~';
  const doc = pastedTextToDoc(md);
  const text = segmentsToText(docToSegments(doc));
  assert.equal(text.includes('WERKCHIP'), false);
  assert.equal(text.includes('curl https://example.com/api'), true);
});

test('quoted fence marker inside an unquoted fence does not close the outer fence', () => {
  const md = [
    '~~~',
    '> ~~~',
    '~~~',
    '',
    'https://github.com/org/repo/blob/main/__init__.py',
  ].join('\n');

  const doc = pastedTextToDoc(md);
  const text = segmentsToText(docToSegments(doc));
  assert.equal(
    text.includes('https://github.com/org/repo/blob/main/__init__.py'),
    true,
  );

  assert.equal(text.includes('**init**'), false);
});

test('URL with underscores inside a Markdown link label stays a single intact link', () => {
  const md =
    '[https://example.com/__init__.py source](https://example.com/docs)';

  const doc = pastedTextToDoc(md);
  assert.equal(segmentsToText(docToSegments(doc)), md);
});

test('image chip placed inside inline code restores to literal [Image N] using attachment order', () => {
  const images = [
    {key: 'img-1', preview: ''},
    {key: 'img-2', preview: ''},
  ];

  const doc = segmentsToDoc(['See `', {image: 'img-2'}, '`'], images);
  assertValidComposerDoc(doc);
  const text = segmentsToText(docToSegments(doc));
  assert.equal(text.includes('WERKCHIP'), false);
  assert.equal(text, 'See `[Image 2]`');
});

test('inline code combined with bold, italic, or strike produces valid ProseMirror marks without crashing', () => {
  const cases = [
    {input: '**`foo`**', expected: '`foo`'},
    {input: '*`foo`*', expected: '`foo`'},
    {input: '~~`foo`~~', expected: '`foo`'},
    {input: '***`foo`***', expected: '`foo`'},
    {input: '__`foo`__', expected: '`foo`'},
    {input: '_`foo`_', expected: '`foo`'},
    {
      input: 'Check **`hydrateNodes`**, *`marks`*, and ~~`oldCode`~~!',
      expected: 'Check `hydrateNodes`, `marks`, and `oldCode`!',
    },
    {
      input: '**before `code` after**',
      expected: '**before** `code` **after**',
    },
    {
      input: '*before `code` after*',
      expected: '*before* `code` *after*',
    },
    {
      input: '~~before `code` after~~',
      expected: '~~before~~ `code` ~~after~~',
    },
    {
      input: '**`a` and `b`**',
      expected: '`a` **and** `b`',
    },
    {
      input: '<sub>**`foo`**</sub> and <kbd>Cmd+K</kbd>',
      expected: '`foo` and Cmd+K',
    },
  ];

  for (const {input, expected} of cases) {
    const pasted = pastedTextToDoc(input);
    assertValidComposerDoc(pasted);
    assert.equal(segmentsToText(docToSegments(pasted)), expected);

    const hydrated = segmentsToDoc([input]);
    assertValidComposerDoc(hydrated);
    assert.equal(segmentsToText(docToSegments(hydrated)), expected);

    // Re-hydrating serialized segments also passes ProseMirror schema validation.
    const roundTripped = segmentsToDoc(docToSegments(hydrated));
    assertValidComposerDoc(roundTripped);
    assert.equal(segmentsToText(docToSegments(roundTripped)), expected);
  }
});

test('nested and duplicate emphasis marks are deduplicated for ProseMirror schema validity', () => {
  const cases = [
    {input: '**__foo__**', expected: '**foo**'},
    {input: '*foo _bar_ baz*', expected: '*foo bar baz*'},
    {input: '***bold* and italic***', expected: '***bold* and italic***'},
    {input: '**bold **nested** bold**', expected: '**bold **nested** bold**'},
    {input: '~~a ~~b~~ c~~', expected: '~~a ~~b~~ c~~'},
  ];

  for (const {input, expected} of cases) {
    const doc = pastedTextToDoc(input);
    assertValidComposerDoc(doc);
    assert.equal(segmentsToText(docToSegments(doc)), expected);
  }
});

test('labeled Markdown links with inline code or conflicting marks stay intact and schema-valid', () => {
  const cases = [
    '[`foo`](https://example.com)',
    '[**`foo`**](https://example.com)',
    '[see `foo` here](https://example.com)',
    '**[`foo`](https://example.com)**',
    '`[foo](https://example.com)`',
    '[`foo`](https://example.com "docs")',
  ];

  for (const input of cases) {
    const doc = pastedTextToDoc(input);
    assertValidComposerDoc(doc);
    const out = segmentsToText(docToSegments(doc));
    assert.equal(out.includes('WERKCHIP'), false);
    assert.ok(out.includes('https://example.com'));
  }

  assert.equal(
    segmentsToText(
      docToSegments(pastedTextToDoc('[`foo`](https://example.com)')),
    ),
    '[`foo`](https://example.com)',
  );

  assert.equal(
    segmentsToText(
      docToSegments(pastedTextToDoc('[**`foo`**](https://example.com)')),
    ),
    '[**`foo`**](https://example.com)',
  );

  assert.equal(
    segmentsToText(
      docToSegments(pastedTextToDoc('[see `foo` here](https://example.com)')),
    ),
    '[see `foo` here](https://example.com)',
  );

  const parenUrlLink = '[`docs`](https://example.com/a(b)/__init__.py)';
  const parenDoc = pastedTextToDoc(parenUrlLink);
  assertValidComposerDoc(parenDoc);
  assert.equal(segmentsToText(docToSegments(parenDoc)), parenUrlLink);

  const escapedParenLink = '[docs](https://example.com/a\\(b)';
  const escapedParenDoc = pastedTextToDoc(escapedParenLink);
  assertValidComposerDoc(escapedParenDoc);
  assert.equal(
    segmentsToText(docToSegments(escapedParenDoc)),
    escapedParenLink,
  );

  const escapedParenImg = '![img](https://example.com/a\\(b.png)';
  const escapedParenImgDoc = pastedTextToDoc(escapedParenImg);
  assertValidComposerDoc(escapedParenImgDoc);
  assert.equal(
    segmentsToText(docToSegments(escapedParenImgDoc)),
    escapedParenImg,
  );
});

test('multi-backtick inline code spans round-trip with sufficient fence length', () => {
  const input = 'Use ```a `` b``` here';
  const doc = pastedTextToDoc(input);
  assertValidComposerDoc(doc);
  assert.equal(segmentsToText(docToSegments(doc)), 'Use ```a `` b``` here');
});

test('edge-case block structures (empty comments, tables with formatted code, list items) pass ProseMirror schema check', () => {
  const tricky = [
    '> <!-- -->',
    '> <!-- empty comment -->',
    '- <!-- -->',
    '- ### Heading in list',
    '- > quote in list',
    '- ```ts\nconst x = 1;\n```',
    '| a | b |\n| --- | --- |\n| **`c`** | d |',
    '| | |\n| --- | --- |\n| | |',
    '> | a |\n> | --- |\n> | b |',
    '<!-- -->',
    '<div></div>',
    '![alt]()',
    '[]()',
    '``',
    '` `',
  ];

  for (const md of tricky) {
    const doc = pastedTextToDoc(md);
    assertValidComposerDoc(doc);
    const rt = segmentsToDoc(docToSegments(doc));
    assertValidComposerDoc(rt);
  }
});

test('plainTextToDoc keeps shell comments and Markdown syntax literal while preserving newlines', () => {
  const shellSnippet = [
    '# List all 12 cases',
    'pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts --list',
    '',
    '# Run by tier or case id, and save/compare A/B runs',
    'pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-suite/runner.ts \\',
    '  --tier all --model gemini-4-neon --label baseline --save /tmp/sm-suite-baseline.json',
  ].join('\n');

  const doc = plainTextToDoc(shellSnippet);
  assert.deepEqual(
    doc.content?.map(b => b.type),
    ['paragraph', 'paragraph'],
  );

  assert.equal(segmentsToText(docToSegments(doc)), shellSnippet);
});

test('plainTextToDoc does not interpret headings, emphasis, lists, quotes, or rules and normalizes CRLF', () => {
  const raw = [
    '## Not a heading',
    '- not a list',
    '> not a quote',
    '---',
    '**not bold** and *not italic* and `not code`',
    '',
    '',
    'after extra blank line',
  ].join('\r\n');

  const doc = plainTextToDoc(raw);
  assert.equal(
    doc.content?.every(b => b.type === 'paragraph'),
    true,
  );

  assert.equal(segmentsToText(docToSegments(doc)), raw.replace(/\r\n/g, '\n'));
});

test('codeBlockClipboardHtml wraps escaped code in pre/code with optional language class', () => {
  assert.equal(
    codeBlockClipboardHtml('# List <all> & "run"\npnpm --list', 'bash'),
    '<pre><code class="language-bash"># List &lt;all&gt; &amp; &quot;run&quot;\npnpm --list</code></pre>',
  );

  assert.equal(
    codeBlockClipboardHtml('plain code'),
    '<pre><code>plain code</code></pre>',
  );
});

test('plainTextToDoc round-trips through docToSegments and segmentsToDoc without turning comments into Markdown', () => {
  const snippet = '# comment\nrun\n\n## not a heading\n- not a list';
  const doc = plainTextToDoc(snippet);
  const segs = docToSegments(doc);
  const restored = segmentsToDoc(segs);

  assert.deepEqual(
    restored.content?.map(b => b.type),
    ['paragraph', 'paragraph'],
  );

  // A second draft save/restore cycle must also stay literal.
  const restoredAgain = segmentsToDoc(docToSegments(restored));
  assert.deepEqual(
    restoredAgain.content?.map(b => b.type),
    ['paragraph', 'paragraph'],
  );

  assert.equal(segmentsToText(docToSegments(restoredAgain)), snippet);
});

test('multiline literal paragraph inside a blockquote prefixes every line with >', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'blockquote',
        content: plainTextToDoc('first\n# second').content ?? [],
      },
    ],
  };

  const segs = docToSegments(doc);
  assert.equal(segmentsToText(segs), '> first\n> # second');

  const restored = segmentsToDoc(segs);
  assert.equal(restored.content?.length, 1);
  assert.equal(restored.content?.[0]?.type, 'blockquote');
  assert.equal(restored.content?.[0]?.content?.[0]?.type, 'paragraph');
});
