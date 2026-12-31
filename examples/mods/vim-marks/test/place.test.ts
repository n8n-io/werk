import assert from 'node:assert/strict';
import {it} from 'node:test';

import {pickLine} from '../src/place.ts';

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
