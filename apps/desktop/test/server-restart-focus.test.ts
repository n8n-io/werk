import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mock, test} from 'node:test';

import type {ServerBridge} from '../src/main/server-process.ts';
import type {ServerStart} from '../src/shared/bridge.ts';

class FakeChild extends EventEmitter {
  readonly sent: unknown[] = [];

  postMessage(message: unknown): void {
    this.sent.push(message);
  }
}

const children: FakeChild[] = [];

mock.module('electron', {
  namedExports: {
    MessageChannelMain: class {},
    utilityProcess: {
      fork: () => {
        const child = new FakeChild();
        children.push(child);

        return child;
      },
    },
  },
});

test('a server that replaces a crashed one starts on whether the window is focused now', async t => {
  const {ServerProcess} = await import('../src/main/server-process.ts');
  t.mock.timers.enable({apis: ['setTimeout']});
  const server = new ServerProcess(
    {shell: {}} as ServerBridge,
    () => {},
    () => {},
  );

  server.start({focused: false} as ServerStart).catch(() => {});
  server.push('windowFocus', true);
  children[0]!.emit('exit', 1);
  t.mock.timers.tick(500);

  assert.equal(children.length, 2);
  const [start] = children[1]!.sent;
  assert.match(JSON.stringify(start), /"start"/);
  assert.match(JSON.stringify(start), /"focused":true/);
});
