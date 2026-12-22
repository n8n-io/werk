import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import test from 'node:test';

import {
  parseInlineMarkdown,
  parseMarkdownToDoc,
  serializeDocToMarkdown,
} from '../src/renderer/src/features/artifacts/doc-editor/markdown-codec';

test('round-trips headings, paragraphs, inline marks, and links', () => {
  const md = [
    '# Title',
    '',
    'Hello **bold**, *italic*, `code`, ~~strike~~, and [Loop](https://n8n.io).',
    '',
    '## Section',
    '',
    'Second paragraph.',
    '',
  ].join('\n');

  const doc = parseMarkdownToDoc(md);
  assert.equal(serializeDocToMarkdown(doc), md);
});

test('preserves YAML frontmatter, HTML comments, and raw HTML blocks', () => {
  const md = [
    '---',
    'name: my-skill',
    'description: Helpful skill',
    '---',
    '',
    '<!-- placeholder: GIF or screenshot -->',
    '',
    '<p align="center">',
    '  <img src="icon.svg" width="72" />',
    '</p>',
    '',
    '# Heading',
    '',
  ].join('\n');

  const doc = parseMarkdownToDoc(md);
  assert.equal(doc.content?.[0]?.type, 'frontmatter');
  assert.equal(doc.content?.[1]?.type, 'htmlComment');
  assert.equal(doc.content?.[2]?.type, 'rawHtml');
  assert.equal(serializeDocToMarkdown(doc), md);
});

test('round-trips bullet, ordered, task, and nested lists', () => {
  const md = [
    '- First',
    '  - Nested child',
    '- Second',
    '',
    '1. Step one',
    '2. Step two',
    '',
    '- [x] Done task',
    '- [ ] Open task',
    '',
  ].join('\n');

  const doc = parseMarkdownToDoc(md);
  assert.equal(serializeDocToMarkdown(doc), md);
});

test('round-trips fenced code blocks, blockquotes, dividers, tables, and images', () => {
  const md = [
    '> **Note:** Something important.',
    '',
    '---',
    '',
    '![Screenshot](./assets/demo.png)',
    '',
    '```ts',
    'const x = 1;',
    'console.log(x);',
    '```',
    '',
    '| Command | Description |',
    '| --- | --- |',
    '| `pnpm desktop` | Start desktop app |',
    '| `pnpm check` | Run all checks |',
    '',
  ].join('\n');

  const doc = parseMarkdownToDoc(md);
  assert.equal(serializeDocToMarkdown(doc), md);
});

test('parses inline code containing markdown characters without mis-parsing them', () => {
  const nodes = parseInlineMarkdown('Use `**not bold**` and **bold**');
  assert.equal(nodes.length, 4);
  assert.deepEqual(nodes[1], {
    type: 'text',
    text: '**not bold**',
    marks: [{type: 'code'}],
  });

  assert.deepEqual(nodes[3], {
    type: 'text',
    text: 'bold',
    marks: [{type: 'bold'}],
  });
});

test('keeps spaces outside bold markers when serializing', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {type: 'text', text: 'Any model. ', marks: [{type: 'bold'}]},
          {type: 'text', text: 'Anthropic, OpenAI'},
        ],
      },
    ],
  };

  assert.equal(
    serializeDocToMarkdown(doc),
    '**Any model.** Anthropic, OpenAI\n',
  );
});

test('does not bold text whose closing marker follows a space, like GitHub', () => {
  const nodes = parseInlineMarkdown('**Any model. **Anthropic');
  assert.deepEqual(nodes, [{type: 'text', text: '**Any model. **Anthropic'}]);
  assert.deepEqual(parseInlineMarkdown('** not bold**'), [
    {type: 'text', text: '** not bold**'},
  ]);
});

test('round-trips inline <sub>, <sup>, and <kbd> marks and ignores them inside code', () => {
  const md = [
    '<sub>Apple Silicon · macOS 12 or later</sub>',
    '',
    'H<sub>2</sub>O, 2<sup>10</sup>, and press <kbd>⌘K</kbd>.',
    '',
    'Literal `<sub>not a tag</sub>` stays code.',
    '',
  ].join('\n');

  const doc = parseMarkdownToDoc(md);
  assert.equal(doc.content?.[0]?.content?.[0]?.marks?.[0]?.type, 'subscript');
  assert.equal(serializeDocToMarkdown(doc), md);
});

test('parses the repository README.md cleanly and round-trips all major sections', () => {
  const readme = readFileSync(
    resolve(import.meta.dirname, '../../../README.md'),
    'utf8',
  );

  const doc = parseMarkdownToDoc(readme);
  const out = serializeDocToMarkdown(doc);

  for (const [heading] of readme.matchAll(/^#{1,3}\s+.+$/gm)) {
    assert.ok(out.includes(heading), `missing heading: ${heading}`);
  }

  assert.equal(serializeDocToMarkdown(parseMarkdownToDoc(out)), out);
});
