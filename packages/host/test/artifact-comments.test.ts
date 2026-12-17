import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {
  awaitsReply,
  type CommentAnchor,
  commentsMessage,
  isUnsent,
  LIST_COMMENTS,
  REPLY_TO_COMMENT,
} from '@n8n-loop/protocol/host-api/comments';

import {COMMENT_BRIDGE} from '../src/canvas/comment-bridge';
import {commentTools} from '../src/canvas/comment-tools';
import {editComments, readComments, replyAsAgent} from '../src/canvas/comments';

const dir = () => mkdtempSync(join(tmpdir(), 'loop-comments-'));
const heading: CommentAnchor = {
  kind: 'element',
  selector: 'body > h2:nth-of-type(1)',
  tag: 'h2',
  text: 'TTL rules',
  fx: 0.5,
  fy: 0.5,
};

const add = (d: string, text: string, anchor: CommentAnchor = heading) =>
  editComments(d, {
    op: 'add',
    group: 'cache',
    page: 'index.html',
    version: 2,
    anchor,
    text,
  });

test('a new comment is numbered and stays unsent until the app sends it', () => {
  const d = dir();
  add(d, 'Why is this 0?');
  const threads = add(d, 'Ask Ivan first', {kind: 'point', x: 10, y: 20});

  assert.deepEqual(
    threads.map(t => [t.n, t.messages[0]!.state, isUnsent(t), awaitsReply(t)]),
    [
      [1, 'unsent', true, false],
      [2, 'unsent', true, false],
    ],
  );

  assert.equal(readComments(d).length, 2);
});

test('sent marks only the given threads', () => {
  const d = dir();
  const [a] = add(d, 'one');
  add(d, 'two');
  const threads = editComments(d, {op: 'sent', ids: [a!.id]});

  assert.deepEqual(
    threads.map(t => t.messages[0]!.state),
    ['sent', 'unsent'],
  );
});

test('a reply in a resolved thread opens it again and queues for the agent', () => {
  const d = dir();
  const [t] = add(d, 'one');
  editComments(d, {op: 'status', id: t!.id, status: 'resolved'});
  const [after] = editComments(d, {op: 'reply', id: t!.id, text: 'and more'});

  assert.equal(after!.status, 'open');
  assert.equal(after!.messages[1]!.state, 'unsent');
});

test('a sent comment awaits a reply until the agent answers by number', () => {
  const d = dir();
  const [made] = add(d, 'one');
  const [sent] = editComments(d, {op: 'sent', ids: [made!.id]});
  assert.equal(awaitsReply(sent!), true);

  replyAsAgent(d, 1, 'Done.', true);
  const [t] = readComments(d);

  assert.equal(t!.status, 'resolved');
  assert.deepEqual(t!.messages.map(m => [m.author, m.text]).at(-1), [
    'agent',
    'Done.',
  ]);

  assert.throws(() => replyAsAgent(d, 7, 'x', false), /no comment #7/);
});

test('a broken file reads as no comments', () => {
  const d = dir();
  writeFileSync(join(d, 'comments.json'), '{"cut sho');

  assert.deepEqual(readComments(d), []);
  add(d, 'fresh');
  assert.equal(
    JSON.parse(readFileSync(join(d, 'comments.json'), 'utf8')).length,
    1,
  );
});

test('the message names each pin and its new text', () => {
  const d = dir();
  const [t] = add(d, 'Why is this 0?');
  const text = commentsMessage('Cache explainer', 3, [t!]);

  assert.match(text, /^A comment on the page "Cache explainer" \(v3\):/);
  assert.match(
    text,
    /#1 on <h2> "TTL rules" \(selector `body > h2:nth-of-type\(1\)`\), made on v2/,
  );

  assert.match(text, /> Why is this 0\?/);
  assert.match(text, new RegExp(REPLY_TO_COMMENT));
});

test('the tools list only what the user sent, and answer on the pin', async () => {
  const d = dir();
  const [first] = add(d, 'Why is this 0?');
  add(d, 'not sent yet');
  editComments(d, {op: 'sent', ids: [first!.id]});
  const {tools} = commentTools({threadDir: d});
  const list = await tools[LIST_COMMENTS]!.run({}, {} as never);

  assert.match(JSON.stringify(list), /#1 \[open\] on <h2> \\"TTL rules\\"/);
  assert.doesNotMatch(JSON.stringify(list), /not sent yet/);

  await tools[REPLY_TO_COMMENT]!.run(
    {comment: 1, text: 'Tool answers change.', resolve: true},
    {} as never,
  );

  assert.equal(readComments(d)[0]!.status, 'resolved');
});

test('the message names the page of the artifact the comments are on', () => {
  const d = dir();
  const [t] = add(d, 'Bigger');
  const text = commentsMessage('Options', 3, [t!], {
    file: 'b.html',
    label: 'Option B',
  });

  assert.match(
    text,
    /^A comment on the page "Options" \(v3, page "Option B", file `b\.html`\):/,
  );
});

test('the agent resolving keeps a thread open while the user has an unsent follow-up', () => {
  const d = dir();
  const [t] = add(d, 'Why is this 0?');
  editComments(d, {op: 'sent', ids: [t!.id]});
  editComments(d, {op: 'reply', id: t!.id, text: 'And the other one?'});

  assert.equal(replyAsAgent(d, 1, 'Fixed.', true).status, 'open');
  assert.equal(readComments(d)[0]!.status, 'open');
});

test('the page bridge is valid script', () => {
  assert.doesNotThrow(() => new Function(COMMENT_BRIDGE));
});
