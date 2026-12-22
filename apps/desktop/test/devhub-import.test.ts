import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {test} from 'node:test';

import type {App} from 'electron';

import {
  registerDevHubImports,
  takeDevHubImport,
} from '../src/main/devhub-import.ts';

const url = `https://devhub.services.n8n.cloud/api/loop/sessions/123/2/download?expires=4102444800&signature=${'ab'.repeat(32)}`;
const link = (target = url) =>
  `loop://import?url=${encodeURIComponent(target)}`;

const headers = {'Content-Type': 'application/octet-stream'};
const app = () => new EventEmitter() as App;

test('cold argv, macOS open-url and warm second-instance each let the page claim one download', async t => {
  const electron = app();
  const wake = t.mock.fn();
  const get = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('bytes', {headers}),
  );

  registerDevHubImports(electron, ['Loop', '--', link()], wake);
  assert.equal(get.mock.callCount(), 0);
  assert.deepEqual(await takeDevHubImport(), Buffer.from('bytes'));
  assert.equal(await takeDevHubImport(), null);
  const preventDefault = t.mock.fn();
  electron.emit(
    'open-url',
    {preventDefault},
    `werk://import?url=${encodeURIComponent(url)}`,
  );

  assert.equal(preventDefault.mock.callCount(), 1);
  assert.deepEqual(await takeDevHubImport(), Buffer.from('bytes'));
  electron.emit('second-instance', {}, ['Loop', link(), '--flag']);
  // An ordinary relaunch should focus the window without dropping or repeating a pending import.
  electron.emit('second-instance', {}, ['Loop']);
  assert.deepEqual(await takeDevHubImport(), Buffer.from('bytes'));
  electron.emit('second-instance', {}, ['Loop', 'loop://thread/1']);
  assert.equal(await takeDevHubImport(), null);
  assert.deepEqual(
    wake.mock.calls.map(call => call.arguments[0]),
    [true, true, true, false, false],
  );

  assert.equal(get.mock.callCount(), 3);

  for (const call of get.mock.calls) {
    const [target, options] = call.arguments;
    assert.equal(target, url);
    assert.equal(options?.method, 'GET');
    assert.equal(options?.credentials, 'omit');
    assert.equal(options?.headers, undefined);
    assert.equal(options?.redirect, 'error');
    assert.ok(options?.signal);
  }
});

test('invalid links never make a request', async t => {
  const get = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('unexpected'),
  );

  const electron = app();
  registerDevHubImports(electron, [], () => {});

  for (const bad of [
    'loop://import?url=%',
    `loop://import?url=${url}`,
    `${link()}&url=second`,
    `${link()}#fragment`,
    link(encodeURIComponent(url)),
    link(url.replace('https:', 'http:')),
    link(url.replace('devhub', 'user@devhub')),
    link(url.replace('.cloud', '.cloud:443')),
    link(url.replace('.cloud', '.cloud.example.com')),
    link(url.replace('/api/', '/other/../api/')),
    link(url.replace('/123/', '/0/')),
    link(url.replace('/2/', '/-2/')),
    link(url.replace('/2/', '/2.1/')),
    link(url.replace('download', 'artifact')),
    link(url.replace('4102444800', '1')),
    link(url.replace('4102444800', '4102444800.0')),
    link(url.replace('signature=', 'other=')),
    link(url.slice(0, -1)),
    link(url.replace('ab', 'AB')),
    link(`${url}&expires=4102444800`),
    link(`${url}#fragment`),
  ]) {
    electron.emit('second-instance', {}, [bad]);
    await assert.rejects(takeDevHubImport(), /Couldn't download/);
  }

  assert.equal(get.mock.callCount(), 0);
});

test('rejects errors, redirects, wrong types, empty, truncated and oversized bodies without leaking the URL', async t => {
  const max = 32 * 1024 * 1024;
  const electron = app();
  registerDevHubImports(electron, [], () => {});

  const take = () => {
    electron.emit('second-instance', {}, [link()]);

    return takeDevHubImport();
  };

  let response: Response | undefined;
  t.mock.method(globalThis, 'fetch', async () => {
    if (!response) throw new Error(`Failed to fetch ${url}`);

    return response;
  });

  const failure = {
    message:
      "Couldn't download the Conveyor session. The link may have expired.",
  };

  await assert.rejects(take(), failure);

  for (response of [
    new Response('redirect', {status: 302, headers}),
    new Response('expired', {status: 403, headers}),
    new Response('not a bundle'),
    new Response('', {headers}),
    new Response('short', {headers: {...headers, 'Content-Length': '100'}}),
    new Response('big', {
      headers: {...headers, 'Content-Length': String(max + 1)},
    }),
  ])
    await assert.rejects(take(), failure);

  const cancel = t.mock.fn();
  const bytes = new Uint8Array(max);

  response = new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.enqueue(new Uint8Array(1));
      },
      cancel,
    }),
    {headers},
  );

  await assert.rejects(take(), failure);
  assert.equal(cancel.mock.callCount(), 1);
  response = new Response(bytes, {headers});
  assert.equal((await take())?.byteLength, max);
});
