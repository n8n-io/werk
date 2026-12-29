import assert from 'node:assert/strict';
import {test} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';

import {
  luauAvailable,
  runLuau,
} from '../../src/control/capabilities/tools/luau-repl.ts';
import type {Reads} from '../../src/control/capabilities/tools/repl-reads.ts';

const text = 'héllo\n"\u0000\\世界';
const reads: Reads = {
  async read(path) {
    return path === 'file' ? text : null;
  },
  async list(dir) {
    return [dir ?? '.', 'file'];
  },
  async search(pattern, dir, options) {
    assert.deepEqual([pattern, dir, options], ['.*', 'src', {literal: true}]);

    return [{line: 3, path: 'file', text}];
  },
};

function run(code: string, state = {}, logs: string[] = []) {
  return runLuau(code, state, reads, new AbortController().signal, line =>
    logs.push(line),
  );
}

test('Luau routes positional helpers through Reads and exchanges plain data', async () => {
  assert.ok(luauAvailable());
  const logs: string[] = [];
  assert.deepEqual(
    await run(
      `
    local match = grep('.*','src')[1]
    print(match.path, match.line)
    return {match=match, files=ls(), content=read(ls('src')[2]), missing=read('missing')==nil}
  `,
      {},
      logs,
    ),
    {
      match: {line: 3, path: 'file', text},
      files: ['.', 'file'],
      content: text,
      missing: true,
    },
  );

  assert.deepEqual(logs, ['file\t3']);
  await assert.rejects(run('return read(42)'), /string arguments/);
  await assert.rejects(run('return grep()'), /positional/);
});

test('Luau only persists explicit state on successful calls in the same session', async () => {
  const state = {};
  await run('x = 5; state.data = {read("file"), false, 42}', state);
  await assert.rejects(run('state.data = nil; error("stop")', state), /stop/);
  assert.deepEqual(await run('assert(x==nil); return state.data', state), [
    text,
    false,
    42,
  ]);

  assert.equal(await run('return state.data'), null);
  assert.deepEqual(state, {});
});

test('Luau guest has no interop, host, reflection or coroutine globals', async () => {
  assert.equal(
    await run(`
    assert(_G==nil and getfenv==nil and setfenv==nil and getmetatable==nil)
    assert(debug==nil and coroutine==nil and os==nil and io==nil and require==nil)
    assert(js==nil and process==nil and loadstring==nil and ...==nil)
    assert(state.constructor==nil and ls().constructor==nil and string.constructor==nil)
    return type(read)
  `),
    'function',
  );

  await assert.rejects(run('return read'), /Unsupported/);
});

test('Luau excludes host approval time from the execution budget', async () => {
  const result = await runLuau(
    'return read("file")',
    {},
    {...reads, read: () => delay(3100, text)},
    new AbortController().signal,
    () => {},
  );

  assert.equal(result, text);
});

test('Luau preserves empty helper arrays in results and session state', async () => {
  const state = {};
  const result = await runLuau(
    'state.matches = grep("nomatch"); return {matches=state.matches, files=ls(), object={}}',
    state,
    {...reads, search: async () => [], list: async () => []},
    new AbortController().signal,
    () => {},
  );

  assert.deepEqual(result, {matches: [], files: [], object: {}});
  assert.deepEqual(await run('return state.matches', state), []);
});

test('Luau prints do not spend the read allowance, but lookups stay bounded', async () => {
  const logs: string[] = [];
  assert.equal(
    await run('for i=1,300 do print(i) end; return read("file")', {}, logs),
    text,
  );

  assert.equal(logs.length, 300);
  await assert.rejects(
    run('for i=1,257 do ls() end'),
    /Too many Luau helper calls/,
  );
});

test('Luau interrupts busy code and aborts pending reads', async () => {
  const controller = new AbortController();
  await assert.rejects(
    runLuau(
      'return read("file")',
      {},
      {
        ...reads,
        read() {
          controller.abort();

          return new Promise(() => {});
        },
      },
      controller.signal,
      () => {},
    ),
    {name: 'AbortError'},
  );

  await assert.rejects(run('read("file"); while true do end'), /timed out/);
  await assert.rejects(
    run('return string.rep("x",80*1024*1024)'),
    /memory|abort|worker stopped/i,
  );
});
