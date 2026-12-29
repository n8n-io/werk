import assert from 'node:assert/strict';
import {test} from 'node:test';

import {takeKey} from '../src/renderer/src/features/vim/keys.ts';
import {
  createDoublePress,
  DOUBLE_PRESS_MS,
} from '../src/renderer/src/lib/double-press.ts';
import {shortcutLabel} from '../src/renderer/src/lib/shortcut-labels.ts';
import {onKeyTaken} from '../src/renderer/src/lib/taken-keys.ts';

test('a second press within the window counts, and a later one starts over', () => {
  const presses = createDoublePress();
  assert.equal(presses.press(0, presses.begin()), false);
  assert.equal(presses.press(DOUBLE_PRESS_MS, presses.begin()), true);

  assert.equal(presses.press(5000, presses.begin()), false);
  assert.equal(presses.press(5001 + DOUBLE_PRESS_MS, presses.begin()), false);
  assert.equal(presses.press(5002 + DOUBLE_PRESS_MS, presses.begin()), true);
});

test('a third press is a first one again', () => {
  const presses = createDoublePress();
  presses.press(0, presses.begin());
  assert.equal(presses.press(100, presses.begin()), true);
  assert.equal(presses.press(200, presses.begin()), false);
});

test('a reset forgets the first press', () => {
  const presses = createDoublePress();
  presses.press(0, presses.begin());
  presses.reset();
  assert.equal(presses.press(100, presses.begin()), false);
});

test('a press recorded after a reset that followed its key does not count', () => {
  const presses = createDoublePress();
  const mark = presses.begin();
  presses.reset();
  assert.equal(presses.press(0, mark), false);
  assert.equal(presses.press(100, presses.begin()), false);
  assert.equal(presses.press(200, presses.begin()), true);
});

test('a key Vim mode takes comes between two presses too', () => {
  const presses = createDoublePress();
  const off = onKeyTaken(() => presses.reset());
  const key = {preventDefault() {}, stopImmediatePropagation() {}};
  presses.press(0, presses.begin());
  takeKey(key);
  assert.equal(presses.press(100, presses.begin()), false);
  off();
  takeKey(key);
  assert.equal(presses.press(200, presses.begin()), true);
});

test('a key pressed twice is labelled twice', () => {
  for (const mac of [true, false])
    assert.equal(shortcutLabel('stop-agent', {mac}), 'Esc Esc');
});
