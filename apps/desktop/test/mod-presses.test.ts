import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {ModPresses} from '../src/renderer/src/features/mods/mod-presses';

const inFlight = () => {
  let done = () => {};

  const wait = new Promise<void>(resolve => {
    done = resolve;
  });

  return {wait, done};
};

describe('ModPresses', () => {
  it('knows its own presses while the call is out, and just after', async () => {
    const presses = new ModPresses(5);
    const call = inFlight();
    let press = '';

    const made = presses.during(async id => {
      press = id;
      await call.wait;
    });

    assert.equal(await presses.pressed(press), true);
    assert.equal(presses.pressed("another window's"), undefined);
    call.done();
    await made;
    assert.equal(await presses.pressed(press), true);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(presses.pressed(press), undefined);
  });

  it('looks for a press in a frame only when something is run, and once', async () => {
    const presses = new ModPresses(0);
    let looked = 0;

    await presses.during(
      async () => {},
      async () => ++looked > 0,
    );

    assert.equal(looked, 0);

    await presses.during(
      async press => {
        assert.equal(await presses.pressed(press), true);
        assert.equal(await presses.pressed(press), true);
      },
      async () => ++looked > 0,
    );

    assert.equal(looked, 1);

    await presses.during(
      async press => assert.equal(await presses.pressed(press), false),
      async () => false,
    );
  });
});
