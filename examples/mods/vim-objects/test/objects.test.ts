import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';

import {configOf} from '../../vim/src/config.ts';
import {matchKeys} from '../../vim/src/keys.ts';
import {lineAt, pairs} from '../src/pairs.ts';

const found = (text: string, index: number, open: string, close: string) =>
  pairs(text, index, open, close).map(([from, to]) => text.slice(from, to));

test('brackets around the cursor, the smallest first', () => {
  const text = 'f(a, g(b)) (c)';
  assert.deepEqual(found(text, 7, '(', ')'), ['(b)', '(a, g(b))']);
  assert.deepEqual(found(text, 6, '(', ')'), ['(b)', '(a, g(b))']);
  assert.deepEqual(found(text, 2, '(', ')'), ['(a, g(b))']);
});

test('with none around the cursor, the next pair', () => {
  assert.deepEqual(found('say "a" or "b"', 0, '"', '"'), ['"a"']);
  assert.deepEqual(found('say "a" or "b"', 9, '"', '"'), ['"b"']);
  assert.deepEqual(found('say "a" or "b"', 13, '"', '"'), ['"b"']);
  assert.deepEqual(found('(a) and', 5, '(', ')'), []);
});

test('an apostrophe is no quote', () => {
  const text = "Don't say 'no', it's fine";
  assert.deepEqual(found(text, 0, "'", "'"), ["'no'"]);
});

test('quotes stay within the line', () => {
  assert.deepEqual(lineAt('one\ntwo\nthree', 5), [4, 7]);
  assert.deepEqual(lineAt('one', 0), [0, 3]);
});

/** What the mod gives the app and Vim when it starts. */
function start() {
  const commands: string[] = [];
  const dataset: Record<string, string> = {};

  new Function(
    'werk',
    readFileSync(new URL('../window.js', import.meta.url), 'utf8'),
  )({
    commands: {register: ({id}: {id: string}) => void commands.push(id)},
    ui: {style: () => {}, root: () => ({dataset})},
    onStop: () => {},
  });

  return {commands, keys: dataset.vimKeys ?? ''};
}

test('its keys work beside Vim’s own', () => {
  const config = configOf({}, true, [{id: 'vim-objects', keys: start().keys}]);

  assert.deepEqual(config.problems, []);

  const run = (contexts: ('visual' | 'text' | 'normal')[], keys: string) => {
    const match = matchKeys(config.keymaps, contexts, keys);

    return match.kind === 'run' ? match.action : match.kind;
  };

  const visual = ['visual', 'text', 'normal'] as const;

  assert.equal(run([...visual], 'i'), 'pending');
  assert.equal(run([...visual], 'i p'), 'werk:mod:vim-objects/inner-paragraph');
  assert.equal(run([...visual], 'y'), 'visual.copy');
  assert.equal(run([...visual], 'o'), 'visual.swap');
  // Outside visual mode `i` and `a` still write.
  assert.equal(run(['text', 'normal'], 'i'), 'mode.insert');
  assert.equal(run(['text', 'normal'], 'a'), 'mode.insert');
});

test('every key names a command the mod adds', () => {
  const {commands, keys} = start();
  const lines = keys.trim().split('\n');
  assert.equal(commands.length, 26);
  assert.equal(lines.length, 28);
  for (const line of lines)
    assert.ok(commands.includes(/= ([\w-]+)/.exec(line)![1]!), line);
});
