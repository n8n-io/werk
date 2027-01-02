import assert from 'node:assert/strict';
import {test} from 'node:test';

import {isPhoneScreen} from '../src/renderer/src/lib/use-is-mobile.ts';

test('a phone stays a phone on its side', () => {
  assert.equal(isPhoneScreen(true, {width: 390, height: 844}), true);
  assert.equal(isPhoneScreen(true, {width: 844, height: 390}), true);
});

test('a tablet or an opened foldable is not a phone', () => {
  assert.equal(isPhoneScreen(true, {width: 820, height: 1180}), false);
  assert.equal(isPhoneScreen(true, {width: 841, height: 673}), false);
});

test('a small screen with a mouse is not a phone', () => {
  assert.equal(isPhoneScreen(false, {width: 1024, height: 576}), false);
});
