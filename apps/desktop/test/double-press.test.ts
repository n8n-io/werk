import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  createDoublePress,
  DOUBLE_PRESS_MS,
} from '../src/renderer/src/lib/double-press.ts';
import {shortcutLabel} from '../src/renderer/src/lib/shortcut-labels.ts';

test('a second press within the window counts, and a later one starts over', () => {
  const presses = createDoublePress();
  assert.equal(presses.press(0), false);
  assert.equal(presses.press(DOUBLE_PRESS_MS), true);

  assert.equal(presses.press(5000), false);
  assert.equal(presses.press(5001 + DOUBLE_PRESS_MS), false);
  assert.equal(presses.press(5002 + DOUBLE_PRESS_MS), true);
});

test('a third press is a first one again', () => {
  const presses = createDoublePress();
  presses.press(0);
  assert.equal(presses.press(100), true);
  assert.equal(presses.press(200), false);
});

test('a reset forgets the first press', () => {
  const presses = createDoublePress();
  presses.press(0);
  presses.reset();
  assert.equal(presses.press(100), false);
});

test('a key pressed twice is labelled twice', () => {
  for (const mac of [true, false])
    assert.equal(shortcutLabel('stop-agent', {mac}), 'Esc Esc');
});
