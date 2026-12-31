// Runs window.js against a stand-in for `werk`, for the parts that need no page.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

function start() {
  const commands = [];
  const context = {
    document: {createElement: () => ({setAttribute() {}})},
    werk: {
      ui: {style: () => () => {}, root: () => ({dataset: {}})},
      commands: {register: command => commands.push(command.id)},
      onStop() {},
    },
  };

  vm.runInNewContext(
    readFileSync(new URL('../window.js', import.meta.url), 'utf8'),
    context,
  );

  return {commands, context};
}

test('registers the command its key runs', () => {
  assert.deepEqual(start().commands, ['jump']);
});

test('one letter each while there are enough, and no label begins another', () => {
  const {context} = start();

  for (const count of [0, 1, 26, 27, 51, 52, 300, 676]) {
    const labels = [...context.labelsFor(count)];
    assert.equal(labels.length, count);
    assert.equal(new Set(labels).size, count);
    assert.ok(
      labels.every(a => labels.every(b => a === b || !b.startsWith(a))),
      `${count}: a label begins another`,
    );

    if (count <= 26) assert.ok(labels.every(label => label.length === 1));
  }

  // More than two letters can label are the caller's to leave out.
  assert.equal(context.labelsFor(677).length, 676);
  // The first places, the nearest, keep a single letter.
  assert.equal(context.labelsFor(100)[0], 'a');
});

test('lower case finds any case, a capital only itself', () => {
  const {context} = start();
  const at = (text, query) => [...context.placesOf(text, query)];
  assert.deepEqual(at('The other theme', 'th'), [0, 5, 10]);
  assert.deepEqual(at('The other theme', 'Th'), [0]);
  assert.deepEqual(at('aaaa', 'aa'), [0, 2]);
  assert.deepEqual(at('nothing', 'zz'), []);
  // `İ` takes two places in lower case: what is after it is still found where it is.
  assert.deepEqual(at('İab İAB', 'ab'), [1, 5]);
});
