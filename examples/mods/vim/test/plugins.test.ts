// The plugins beside this mod, all on at once: none takes a key of Vim's or of another, and each key runs something.
import assert from 'node:assert/strict';
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {test} from 'node:test';

import {configOf} from '../src/config.ts';

/** Stands in for whatever of the page a script touches while it starts. */
const anything: unknown = new Proxy(() => {}, {
  get: (_, name) => (name === Symbol.toPrimitive ? () => '' : anything),
  apply: () => anything,
  construct: () => anything as object,
  set: () => true,
});

function start(id: string) {
  const commands: string[] = [];
  const dataset: Record<string, string> = {};
  const file = new URL(`../../${id}/window.js`, import.meta.url);
  new Function('werk', 'document', 'window', readFileSync(file, 'utf8'))(
    {
      commands: {register: (c: {id: string}) => void commands.push(c.id)},
      ui: {style: () => {}, root: () => ({dataset, append: () => {}})},
      storage: {get: () => undefined},
      keys: anything,
      onStop: () => {},
    },
    anything,
    anything,
  );

  return {id, commands, keys: dataset.vimKeys ?? ''};
}

test('the plugins here work together', () => {
  const plugins = ['vim-code', 'vim-jump', 'vim-marks', 'vim-objects'].map(
    start,
  );

  for (const apple of [true, false])
    assert.deepEqual(configOf({}, apple, plugins).problems, []);

  for (const {id, commands, keys} of plugins) {
    const named = [...keys.matchAll(/ = ([\w-]+)/g)].map(([, name]) => name);
    assert.ok(named.length > 0, id);
    for (const name of named) assert.ok(commands.includes(name!), name);
  }
});

test('every example can be built on Windows, and shows no picture it has not got', () => {
  const mods = new URL('../../', import.meta.url);

  for (const {name} of readdirSync(mods, {withFileTypes: true}).filter(each =>
    each.isDirectory(),
  )) {
    const own = new URL(`${name}/`, mods);
    const read = (file: string) =>
      existsSync(new URL(file, own))
        ? readFileSync(new URL(file, own), 'utf8')
        : '';

    // Paths there have backslashes, and what is in `.bin` is no program.
    assert.doesNotMatch(
      read('build.mjs'),
      /\.bin\/|split\('\/node_modules/,
      name,
    );

    for (const [, picture] of read('README.md').matchAll(/([\w./-]+\.png)\b/g))
      assert.ok(existsSync(new URL(picture!, own)), `${name}: ${picture}`);
  }
});
