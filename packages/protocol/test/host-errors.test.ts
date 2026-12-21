import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MessageChannel} from 'node:worker_threads';

import {
  claudeCliCode,
  claudeCliProblemOf,
} from '../src/host-api/claude-cli-problems.ts';
import {
  decodeHostError,
  encodeHostError,
  HostError,
  hostErrorInfo,
} from '../src/host-api/errors.ts';
import {RpcPeer} from '../src/host-api/port-rpc.ts';

test('a host error round-trips through a message-only transport', () => {
  const info = {code: 'claude-cli.login-failed', detail: 'exit 1\nOAuth error'};
  const wire = encodeHostError('Claude sign-in failed. Try again.', info);
  // Electron wraps it; the renderer strips that before decoding.
  assert.deepEqual(decodeHostError(wire), {
    message: 'Claude sign-in failed. Try again.',
    info,
  });

  assert.deepEqual(decodeHostError('plain message'), {
    message: 'plain message',
  });
});

test('only HostErrors carry info: Node error codes are not passed on', () => {
  const nodeErr = Object.assign(new Error('nope'), {code: 'ENOENT'});
  assert.equal(hostErrorInfo(nodeErr), undefined);
  assert.equal(hostErrorInfo('string'), undefined);
  assert.deepEqual(hostErrorInfo(new HostError('x', {code: 'a'})), {code: 'a'});
});

test('the port transport carries code and detail', async () => {
  const {port1, port2} = new MessageChannel();
  const a = new RpcPeer({post: m => port1.postMessage(m)});
  const b = new RpcPeer({post: m => port2.postMessage(m)}, () => {
    throw new HostError('short', {code: 'claude-cli.outdated', detail: 'raw'});
  });

  port1.on('message', d => a.receive(d));
  port2.on('message', d => b.receive(d));

  await assert.rejects(a.call('x'), (err: Error) => {
    assert.equal(err.message, 'short');
    assert.deepEqual(hostErrorInfo(err), {
      code: 'claude-cli.outdated',
      detail: 'raw',
    });

    return true;
  });

  port1.close();
});

test('Claude Code problem codes parse back, and unknown ones do not', () => {
  assert.equal(claudeCliProblemOf(claudeCliCode('api-key')), 'api-key');
  assert.equal(claudeCliProblemOf('claude-cli.something-new'), undefined);
  assert.equal(claudeCliProblemOf('other.missing'), undefined);
  assert.equal(claudeCliProblemOf(undefined), undefined);
});
