// The built window.js as Werk loads it.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {it} from 'node:test';
import vm from 'node:vm';

const read = name =>
  readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

function load() {
  const got = {commands: [], stops: [], styles: [], made: [], removed: 0};

  const element = () => {
    const made = {setAttribute: () => {}, remove: () => got.removed++};
    got.made.push(made);

    return made;
  };

  vm.runInNewContext(read('window.js'), {
    werk: {
      onStop: fn => got.stops.push(fn),
      commands: {register: command => got.commands.push(command)},
      ui: {
        style: css => got.styles.push(css),
        root: () => ({append: () => {}, dataset: {}}),
      },
    },
    document: {createElement: element, documentElement: {dataset: {}}},
    setTimeout: () => 0,
    clearTimeout,
  });

  return got;
}

it('adds its commands, and lets go', () => {
  const got = load();
  assert.deepEqual(
    got.commands.map(c => c.id),
    ['set', 'jump', 'list'],
  );

  assert.equal(got.styles.length, 1);
  got.stops.forEach(stop => stop());
  assert.equal(got.removed, 1);
});

it('sets no mark from Cmd+K, where the Vim cursor is not lent', () => {
  const got = load();
  got.commands[0].run();
  assert.match(got.made[0].textContent, /with its key/);
});
