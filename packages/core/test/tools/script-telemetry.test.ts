import assert from 'node:assert/strict';
import {rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {test, type TestContext} from 'node:test';

import {runScriptTool} from '../../src/control/capabilities/tools/run-script.ts';
import {tempSandbox} from '../helpers.ts';

function fixture(t: TestContext, repl: 'python' | 'luau') {
  const {dir, sandbox} = tempSandbox();
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  writeFileSync(path.join(dir, 'private.txt'), 'secret');
  const tool = runScriptTool({repl});

  return async (input: object, ok = true) => {
    const result = await tool.run(
      {title: 'Inspect', ...input},
      {
        sandbox,
        signal: new AbortController().signal,
        onOutput() {},
        authorizeTool: async () => ({}),
      },
    );

    assert.equal(result.ok, ok, result.output);
    const metrics = result.meta?.scriptTelemetry;
    assert.ok(metrics);
    assert.doesNotMatch(JSON.stringify(metrics), /private|secret|Inspect/);

    return metrics;
  };
}

test('JavaScript fallback counts workspace helper attempts even beyond the transcript cap', async t => {
  const run = fixture(t, 'python');
  const code =
    'await fs.list(); await fs.search("secret"); for (let i=0;i<65;i++) await fs.read("private.txt"); await fs.readRanges("private.txt",[[1,1]]); return "π"';

  const metrics = await run({code});
  assert.deepEqual(metrics, {
    runtime: 'javascript',
    coldStart: true,
    initMs: metrics.initMs,
    outputBytes: metrics.outputBytes,
    deadlineExceeded: false,
    scriptBytes: Buffer.byteLength(code),
    stepCount: 68,
    catalogCalls: [],
    readCount: 66,
    listCount: 1,
    searchCount: 1,
    hostLookupMs: metrics.hostLookupMs,
  });

  assert.ok((metrics.hostLookupMs ?? -1) >= 0);
  assert.ok((metrics.initMs ?? -1) >= 0);
  assert.ok((metrics.outputBytes ?? 0) > 0);
  const failed = await run({code: 'await fs.read("missing")'}, false);
  assert.equal(failed.readCount, 1);
  const syntaxError = await run({code: 'return !'}, false);
  assert.equal(syntaxError.stepCount, 0);
  assert.equal(syntaxError.hostLookupMs, 0);
});

for (const runtime of ['python', 'luau'] as const) {
  test(
    runtime +
      ' reports setup, successful snapshot and restored state on failure',
    async t => {
      const run = fixture(t, runtime);
      const code =
        runtime === 'python'
          ? 'x=read("private.txt")\nls()\ngrep("secret")'
          : 'state.x=read("private.txt"); ls(); return grep("secret")';

      const first = await run({[runtime]: code});
      assert.equal(first.runtime, runtime);
      assert.equal(first.scriptBytes, Buffer.byteLength(code));
      assert.equal(first.coldStart, true);
      assert.equal(first.stateRestored, false);
      assert.ok((first.stateBytes ?? -1) > 0);
      assert.ok((first.initMs ?? -1) >= 0);
      assert.deepEqual(
        [first.readCount, first.listCount, first.searchCount],
        [1, 1, 1],
      );

      const failed = await run({[runtime]: 'read("missing")'}, false);
      assert.equal(failed.runtime, runtime);
      assert.equal(failed.deadlineExceeded, false);
      assert.equal(failed.coldStart, runtime === 'luau');
      assert.equal(failed.stateRestored, true);
      assert.equal(failed.stateBytes, undefined);
      assert.ok((failed.initMs ?? -1) >= 0);
      assert.equal(failed.readCount, 1);
      assert.ok((failed.hostLookupMs ?? -1) >= 0);
    },
  );
}

test('interpreter deadlines are recorded even before the outer script deadline', async t => {
  const python = fixture(t, 'python');
  const luau = fixture(t, 'luau');
  const results = await Promise.all([
    python({python: 'while True: pass'}, false),
    luau({luau: 'while true do end'}, false),
  ]);

  for (const metrics of results) assert.equal(metrics.deadlineExceeded, true);
  const js = await python({code: 'while (true) {}', timeout_ms: 1000}, false);
  assert.equal(js.deadlineExceeded, true);
});

for (const repl of ['python', 'luau'] as const) {
  test(
    repl + ' large results point to the JavaScript recovery path',
    async t => {
      const {dir, sandbox} = tempSandbox();
      t.after(() => rmSync(dir, {recursive: true, force: true}));
      const tool = runScriptTool({repl});
      const ctx = {
        sandbox,
        signal: new AbortController().signal,
        onOutput() {},
      };

      const snippet =
        repl === 'python' ? '"x" * 60000' : 'return string.rep("x", 60000)';

      const result = await tool.run({title: 'large', [repl]: snippet}, ctx);
      const preview = result.meta?.spill?.previewText ?? '';
      assert.match(preview, /via JavaScript code/);
      const recovered = await tool.run(
        {title: 'size', code: 'return state._last.length'},
        ctx,
      );

      assert.equal(JSON.parse(recovered.output).result, 60000);
    },
  );
}
