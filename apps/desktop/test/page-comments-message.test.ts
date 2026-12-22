import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  commentsMessage,
  type CommentThread,
} from '@n8n-werk/protocol/host-api/comments';

import {parsePageCommentsMessage} from '../src/renderer/src/lib/page-comments-message';

function thread(
  overrides: Partial<CommentThread> & {n: number; text: string},
): CommentThread {
  const {n, text, ...rest} = overrides;

  return {
    id: `t-${n}`,
    n,
    group: 'script-card-impl',
    page: 'index.html',
    version: 1,
    anchor: {
      kind: 'element',
      selector: '#root > div:nth-of-type(1)',
      tag: 'div',
      text: 'sample element',
      fx: 0.5,
      fy: 0.5,
    },
    status: 'open',
    messages: [{id: `m-${n}`, author: 'user', text, state: 'unsent', at: 1}],
    createdAt: 1,
    ...rest,
  };
}

describe('parsePageCommentsMessage', () => {
  it('parses a single element comment with file', () => {
    const raw = commentsMessage(
      'Script card (real ScriptResult component)',
      1,
      [
        thread({
          n: 1,
          text: "this doesn't look like my terminal in loop. can we make it look closer to it?",
        }),
      ],
      {file: 'index.html'},
    );

    const parsed = parsePageCommentsMessage(raw);
    assert.ok(parsed);
    assert.equal(parsed.title, 'Script card (real ScriptResult component)');
    assert.equal(parsed.version, 1);
    assert.equal(parsed.file, 'index.html');
    assert.equal(parsed.pageLabel, undefined);
    assert.equal(parsed.items.length, 1);
    assert.equal(parsed.items[0]?.n, 1);
    assert.equal(
      parsed.items[0]?.text,
      "this doesn't look like my terminal in loop. can we make it look closer to it?",
    );
  });

  it('parses multiple comments with multi-line text, free pin, page label, and thread replies', () => {
    const raw = commentsMessage(
      'Options',
      3,
      [
        thread({
          n: 2,
          version: 2,
          text: 'First line\n\nSecond paragraph',
          anchor: {kind: 'point', x: 120, y: 340},
        }),
        thread({
          n: 5,
          text: 'Follow-up note',
          messages: [
            {id: 'm1', author: 'user', text: 'Initial', state: 'sent', at: 1},
            {id: 'm2', author: 'agent', text: 'Done', state: 'sent', at: 2},
            {
              id: 'm3',
              author: 'user',
              text: 'Follow-up note',
              state: 'unsent',
              at: 3,
            },
          ],
        }),
      ],
      {file: 'b.html', label: 'Option B'},
    );

    const parsed = parsePageCommentsMessage(raw);
    assert.ok(parsed);
    assert.equal(parsed.title, 'Options');
    assert.equal(parsed.version, 3);
    assert.equal(parsed.pageLabel, 'Option B');
    assert.equal(parsed.file, 'b.html');
    assert.equal(parsed.items.length, 2);
    assert.equal(parsed.items[0]?.n, 2);
    assert.equal(parsed.items[0]?.madeOnVersion, 2);
    assert.equal(parsed.items[0]?.text, 'First line\n\nSecond paragraph');
    assert.equal(parsed.items[1]?.n, 5);
    assert.equal(parsed.items[1]?.replyCount, 3);
    assert.equal(parsed.items[1]?.text, 'Follow-up note');
  });

  it('returns null for ordinary user messages', () => {
    assert.equal(
      parsePageCommentsMessage('A comment on the page "Foo" (v1):'),
      null,
    );

    assert.equal(parsePageCommentsMessage('looks good! do it'), null);
  });
});
