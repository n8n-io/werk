// Runs the built window.js against a stand-in for `werk` and just enough of a page.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import vm from 'node:vm';

function start() {
  const calls = {answer: 0, registered: [], removed: 0};
  const element = () => ({
    dataset: {},
    isConnected: false,
    setAttribute() {},
    toggleAttribute() {},
    addEventListener() {},
    append() {},
    replaceChildren() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: () => false,
    remove() {},
    focus() {},
  });

  let tell;
  const context = {
    document: {
      body: element(),
      activeElement: null,
      createElement: element,
      querySelector: () => null,
      querySelectorAll: () => [],
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    window: {setTimeout: () => 1},
    clearTimeout() {},
    werk: {
      mod: {id: 'ask', name: 'Ask'},
      onStop() {},
      commands: {
        register(command) {
          calls.registered.push(command.id);

          return () => calls.removed++;
        },
      },
      keys: {on: () => () => {}},
      focus: {set: () => true},
      ui: {style: () => () => {}},
      questions: {
        watch(fn) {
          tell = fn;
          fn([]);
        },
        answer() {
          calls.answer++;

          return true;
        },
      },
      storage: {get: () => undefined, set() {}},
    },
  };

  vm.runInNewContext(
    readFileSync(new URL('../window.js', import.meta.url), 'utf8'),
    context,
  );

  return {calls, tell: questions => tell(questions)};
}

const card = {
  id: 'r1',
  thread: 't1',
  title: 'Go?',
  questions: [
    {
      id: '0',
      type: 'confirm',
      prompt: 'Go?',
      options: [{label: 'Yes'}, {label: 'No'}],
      multiple: false,
      allowsText: true,
    },
  ],
};

test('questions arriving and leaving never answer anything', () => {
  const {calls, tell} = start();
  tell([card]);
  tell([card]);
  tell([]);
  assert.equal(calls.answer, 0);
});

test('its command is there only while something is asked', () => {
  const {calls, tell} = start();
  assert.deepEqual(calls.registered, []);
  tell([card]);
  tell([card]);
  assert.deepEqual(calls.registered, ['answer']);
  tell([]);
  assert.equal(calls.removed, 1);
});
