import assert from 'node:assert/strict';
import {it} from 'node:test';

import {type Going, inThread} from '../src/find.ts';
import {pickLine, placeAt} from '../src/place.ts';

const code = ['function f() {', '  return 1;', '}', 'const two = 2;', '}'];

it('finds the same line, the right one of equal ones', () => {
  assert.equal(pickLine(code, {line: '  return 1;', nth: 0}), 1);
  assert.equal(pickLine(code, {line: '}', nth: 1}), 4);
  // One of them was taken out since: the nearest that is left.
  assert.equal(pickLine(code.slice(0, 4), {line: '}', nth: 1}), 2);
});

it('finds a paragraph that went on being written', () => {
  const texts = ['Intro', 'The answer is forty two, and here is why.'];
  assert.equal(pickLine(texts, {line: 'The answer is forty', nth: 0}), 1);
});

it('says a line is gone rather than take another', () => {
  assert.equal(pickLine(code, {line: 'return 2;', nth: 0}), -1);
  assert.equal(pickLine(code, {line: 'const', nth: 0}), -1);
  assert.equal(pickLine([], {line: '}', nth: 0}), -1);
});

it('is on the line the cursor is on, of several in one text', () => {
  // `first`, `second` and, after a blank line, `last` in one node, as in a plain code block.
  const [node, other] = ['first\nsecond\n\nlast', 'other'];
  const line = (text: string, from: number, own = node) => ({
    text,
    parts: [{node: own, from, at: 0, length: text.length}],
  });

  const lines = [
    line('first', 0),
    line('second', 6),
    line('last', 14),
    line('other', 0, other),
  ];

  const at = (offset: number) => placeAt(lines, node, offset);
  assert.deepEqual(at(2), {index: 0, column: 2});
  assert.deepEqual(at(5), {index: 0, column: 5});
  assert.deepEqual(at(6), {index: 1, column: 0});
  assert.deepEqual(at(9), {index: 1, column: 3});
  assert.deepEqual(at(13), {index: 1, column: 6});
  assert.deepEqual(at(15), {index: 2, column: 1});
  assert.equal(placeAt(lines, 'elsewhere', 0), undefined);
});

it('gives up once another thread is on screen', t => {
  let shown: string | undefined = 'one';
  let stopped = false;
  const before = globalThis.document;
  t.after(() => void Object.assign(globalThis, {document: before}));
  Object.assign(globalThis, {
    document: {
      querySelector: () =>
        shown && {
          closest: () => ({getAttribute: () => shown}),
          querySelector: () => null,
        },
    },
  });

  const {over} = inThread({over: () => stopped} as Going, {thread: 'one'});
  assert.equal(over(), false);
  shown = 'two';
  assert.equal(over(), true);
  shown = undefined;
  assert.equal(over(), true);
  shown = 'one';
  stopped = true;
  assert.equal(over(), true);
});
