import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  openableUrl,
  parentDir,
  resolveMarkdownPaths,
} from '../src/renderer/src/components/file-paths';
import {
  type HastNode,
  isBoldLead,
  markdownBlocks,
  separateOrderedLists,
} from '../src/renderer/src/components/markdown-blocks';

test('a web address in inline code opens; a local one or mixed text stays code', () => {
  assert.equal(openableUrl('https://api.slack.com/apps'), true);
  assert.equal(openableUrl('http://example.com/a?b=1'), true);
  assert.equal(openableUrl('http://127.0.0.1:33418/oauth/callback'), false);
  assert.equal(openableUrl('http://localhost:33418/oauth/callback'), false);
  assert.equal(openableUrl('http://[::1]:3000/'), false);
  assert.equal(openableUrl('GET https://api.slack.com/apps'), false);
  assert.equal(openableUrl('ftp://example.com'), false);
  assert.equal(openableUrl('src/app.ts'), false);
});

test('splits paragraphs at blank lines', () => {
  assert.deepEqual(markdownBlocks('one\ntwo\n\nthree'), [
    'one\ntwo\n',
    'three',
  ]);
});

test('keeps blank lines inside a code fence', () => {
  const fenced = '```ts\na\n\nb\n```';
  assert.deepEqual(markdownBlocks(`intro\n\n${fenced}\n\nafter`), [
    'intro\n',
    `${fenced}\n`,
    'after',
  ]);
});

test('an unclosed fence takes the rest, as while streaming', () => {
  assert.deepEqual(markdownBlocks('intro\n\n```\na\n\nb'), [
    'intro\n',
    '```\na\n\nb',
  ]);
});

test('loose lists and indented continuations stay one block', () => {
  const list = '1. a\n\n2. b\n\n   more of b\n\n- c';
  assert.deepEqual(markdownBlocks(list), [list]);
});

test('reference definitions keep the text whole', () => {
  const text = 'see [x]\n\nmore\n\n[x]: https://example.com';
  assert.deepEqual(markdownBlocks(text), [text]);
});

test('joining the blocks gives back the text', () => {
  const text =
    '# H\n\npara\n\n```\ncode\n\n```\n\n> quote\n\n| a |\n|---|\n\nend\n';

  assert.equal(markdownBlocks(text).join('\n'), text);
});

test('separates a non-1 ordered list that directly follows a paragraph', () => {
  const text =
    '**Hard to scan**\n5. **First.** Detail.\n6. **Second.** Detail.';

  assert.equal(
    separateOrderedLists(text),
    '**Hard to scan**\n\n5. **First.** Detail.\n6. **Second.** Detail.',
  );

  assert.deepEqual(markdownBlocks(text), [
    '**Hard to scan**\n\n5. **First.** Detail.\n6. **Second.** Detail.',
  ]);
});

test('leaves 1. lists, existing lists, headings, code fences and years alone', () => {
  const cases = [
    '**Breaks the flow**\n1. First\n2. Second',
    '### Heading\n5. Fifth\n6. Sixth',
    '1. First\n2. Second\n3. Third',
    '```\npara\n5. inside fence\n```',
    'In\n2026. That was the year.',
    '- bullet\n5. still inside list',
  ];

  for (const text of cases) {
    assert.equal(separateOrderedLists(text), text);
  }
});

const strong = (text: string): HastNode => ({
  type: 'element',
  tagName: 'strong',
  children: [{type: 'text', value: text}],
});

const textNode = (value: string): HastNode => ({type: 'text', value});

test('isBoldLead promotes bold titles and labels to their own line', () => {
  const cases: [string, string][] = [
    ['For engineers:', ' We changed it.'],
    ['Split Settings.', ' Move tabs out.'],
    ['Title (P1)', ' The route skips auth.'],
    ['Missing auth check', '\nThe route skips auth.'],
    ['工程师注意：', '我们修改了逻辑。'],
  ];

  for (const [lead, rest] of cases) {
    assert.equal(isBoldLead([strong(lead), textNode(rest)]), true);
  }
});

test('isBoldLead stays inline when punctuation is attached right after strong', () => {
  const cases: [string, string][] = [
    ['DevHub review findings (all resolved)', ':\n'],
    ['Title (P1)', ': Details follow.'],
    ['Add a button (optional)', ', and wire it.'],
    ['Rebase & conflict resolution', ': Rebased'],
  ];

  for (const [lead, rest] of cases) {
    assert.equal(isBoldLead([strong(lead), textNode(rest)]), false);
  }
});

test('parentDir returns the directory of a relative path or empty for root files', () => {
  assert.equal(parentDir('README.md'), '');
  assert.equal(
    parentDir('.n8n-loop/evidence/shared-review/index.md'),
    '.n8n-loop/evidence/shared-review',
  );

  assert.equal(parentDir('docs/guide.md'), 'docs');
});

test('resolveMarkdownPaths resolves relative images and links against the Markdown file directory', () => {
  const base = {folder: 'rokura', dir: '.n8n-loop/evidence/shared-review'};

  assert.deepEqual(resolveMarkdownPaths('04-branch-diff.png', base), [
    'rokura/.n8n-loop/evidence/shared-review/04-branch-diff.png',
    'rokura/04-branch-diff.png',
  ]);

  assert.deepEqual(resolveMarkdownPaths('./07-gutter.png', base), [
    'rokura/.n8n-loop/evidence/shared-review/07-gutter.png',
  ]);

  assert.deepEqual(resolveMarkdownPaths('../other/shot.png', base), [
    'rokura/.n8n-loop/evidence/other/shot.png',
  ]);

  assert.deepEqual(resolveMarkdownPaths('04-branch-diff.png?raw=1#top', base), [
    'rokura/.n8n-loop/evidence/shared-review/04-branch-diff.png',
    'rokura/04-branch-diff.png',
  ]);

  assert.deepEqual(resolveMarkdownPaths('apps/desktop/src/app.tsx:42', base), [
    'rokura/.n8n-loop/evidence/shared-review/apps/desktop/src/app.tsx:42',
    'rokura/apps/desktop/src/app.tsx:42',
  ]);

  assert.deepEqual(resolveMarkdownPaths('/docs/logo.png', base), [
    'rokura/docs/logo.png',
    '/docs/logo.png',
  ]);

  assert.deepEqual(resolveMarkdownPaths('../../../../etc/passwd', base), []);
  assert.deepEqual(
    resolveMarkdownPaths('.n8n-loop/evidence/shared-review/04-branch-diff.png'),
    ['.n8n-loop/evidence/shared-review/04-branch-diff.png'],
  );
});

test('isBoldLead handles Arabic/Persian/Urdu punctuation', () => {
  const leadQuestion: HastNode[] = [
    {
      type: 'element',
      tagName: 'strong',
      children: [{type: 'text', value: 'هل هذا يعمل؟'}],
    },
    {type: 'text', value: ' نعم، يعمل بشكل صحيح.'},
  ];

  assert.equal(isBoldLead(leadQuestion), true);

  const attachedComma: HastNode[] = [
    {
      type: 'element',
      tagName: 'strong',
      children: [{type: 'text', value: 'ملاحظة؟'}],
    },
    {type: 'text', value: '، تفاصيل إضافية'},
  ];

  assert.equal(isBoldLead(attachedComma), false);
});
