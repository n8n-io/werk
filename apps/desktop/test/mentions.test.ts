import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  loopTarget,
  MENTION_RE,
  mentionOf,
  mentionText,
  pathMention,
  targetId,
} from '../src/renderer/src/features/mentions/mention.ts';

const parse = (text: string) => [...text.matchAll(MENTION_RE)].map(mentionOf);

test('a mention reads back as itself from the text it is sent as', () => {
  for (const m of [
    pathMention('apps/desktop/src/main/github.ts'),
    pathMention('apps/desktop/src/renderer/src/features/bots', true),
    {
      kind: 'thread' as const,
      target: loopTarget('thread', 't-1'),
      label: 'Release 0.42 notes',
    },
    {kind: 'bot' as const, target: loopTarget('bot', 'b 1'), label: 'Triage'},
    {
      kind: 'app' as const,
      target: loopTarget('app', 'linear'),
      label: 'linear',
    },
    {
      kind: 'project' as const,
      target: loopTarget('project', 'p1'),
      label: 'instance-ai',
    },
  ])
    assert.deepEqual(parse(`see ${mentionText(m)} please`), [m]);
});

test('a folder is told from a file by its trailing slash', () => {
  const [folder] = parse(mentionText(pathMention('packages/host/src/', true)));
  assert.equal(folder?.kind, 'folder');
  assert.equal(folder?.label, 'src');
});

test('ids with odd characters survive the address', () => {
  assert.equal(targetId(loopTarget('app', 'my server/v2')), 'my server/v2');
  assert.equal(targetId('apps/x.ts'), undefined);
});

test("a markdown link to a web page or one the user wrote isn't a mention", () => {
  assert.deepEqual(parse('[@docs](https://example.com) and [docs](a.ts)'), []);
});

test('brackets in a label cannot end the link early', () => {
  const m = {
    kind: 'thread' as const,
    target: loopTarget('thread', 't'),
    label: 'Fix [WIP]',
  };

  assert.equal(parse(mentionText(m))[0]?.label, 'Fix  WIP');
});

test('a path with spaces or parentheses stays one link', () => {
  const m = pathMention('docs/notes (old)/a b.md');
  const [back] = parse(mentionText(m));
  assert.equal(back?.label, 'a b.md');
});

test('loopTarget emits werk:// while legacy loop:// mentions still parse', () => {
  assert.equal(loopTarget('thread', 't-1'), 'werk://thread/t-1');

  const legacy = parse(
    'check [@Old thread](loop://thread/t-1) and [@Bot](loop://bot/b%201)',
  );

  assert.deepEqual(legacy, [
    {kind: 'thread', target: 'loop://thread/t-1', label: 'Old thread'},
    {kind: 'bot', target: 'loop://bot/b%201', label: 'Bot'},
  ]);

  assert.equal(targetId('loop://thread/t-1'), 't-1');
  assert.equal(targetId('loop://bot/b%201'), 'b 1');
});
