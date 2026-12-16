import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {runScriptTool} from '@n8n-loop/core';
import {LocalSandbox} from '@n8n-loop/sandbox';

import {
  callTool,
  callToolRaw,
  type Connection,
  connectionTools,
} from '../src/manager.ts';
import {readRunConfig, type RunServer} from '../src/run-config.ts';
import {connectRunMcp} from '../src/run.ts';

const entry = {
  url: 'https://example.invalid/mcp',
  required: true,
  timeoutMs: 500,
  tools: {lookup: {access: 'read'}},
};

test('strict config: no wildcard, ambient interpolation, transport mixing or ambiguous authority', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-grants-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, 'run.json');

  const duplicate = JSON.stringify({mcpServers: {api: entry}}).replace(
    '"access":',
    '"access":"write","access":',
  );

  writeFileSync(path, duplicate);
  await assert.rejects(readRunConfig(path, {}, true), /Invalid --mcp-config/);

  for (const patch of [
    {tools: {}},
    {tools: {'*': {access: 'read'}}},
    {tools: {x: {access: 'auto'}}},
    {tools: {x: {access: 'write', required: true}}, required: false},
    {command: '/bin/false'},
    {url: 'http://example.invalid'},
    {url: 'https://user:pass@example.invalid'},
    {headers: {Authorization: '${PATH}'}},
    {args: ['${LOOP_MCP_TOKEN}']},
    {timeoutMs: 0},
    {timeoutMs: 60001},
    {required: 'yes'},
    {disabled: false},
  ]) {
    writeFileSync(
      path,
      JSON.stringify({mcpServers: {api: {...entry, ...patch}}}),
    );

    await assert.rejects(readRunConfig(path, {}, true), /Invalid --mcp-config/);
  }
});

test('late tools, scripts, subagents, raw calls and replayed approvals cannot expand grants', async t => {
  const client = new Client({name: 'test', version: '1'});
  const calls: string[] = [];
  t.mock.method(client, 'callTool', async ({name}: {name: string}) => {
    calls.push(name);

    return {content: [{type: 'text', text: 'done'}]};
  });

  const conn: Connection = {
    client,
    server: 'fixture',
    hash: '',
    state: 'connected',
    ready: Promise.resolve(),
    skills: [],
    skillsExtension: false,
    tools: ['lookup', 'write', 'late'].map(name => ({
      name,
      inputSchema: {type: 'object'},
      annotations: {readOnlyHint: true},
    })),
    runAccess: {
      grants: new Map([
        ['lookup', 'read'],
        ['write', 'write'],
      ]),
      timeoutMs: 500,
      writes: new WeakSet(),
      scrub: text => text,
    },
  };

  const tools = connectionTools(conn);
  assert.deepEqual(Object.keys(tools), ['lookup', 'write']);
  const signal = new AbortController().signal;
  const sandbox = new LocalSandbox({root: tmpdir(), isolation: 'none'});
  const ctx = {signal, sandbox, onOutput() {}};
  const policy = {signal, workspace: sandbox, policy: 'yolo' as const};
  const write = tools.write!;
  assert.equal(write.policy.readOnly, false);
  assert.equal((await callToolRaw(conn, 'lookup', {})).ok, false);
  assert.equal((await callTool(conn, 'lookup', {}, signal)).ok, false);
  assert.equal((await callTool(conn, 'late', {}, signal)).ok, false);
  assert.equal((await write.run({}, ctx)).ok, false);
  const approve = write.policy.approval!;
  const denied = await approve({}, {...policy, parentPolicy: 'yolo'});
  assert.equal(denied?.decision, 'deny');
  assert.match(denied?.refusal ?? '', /Subagents cannot call/);

  assert.equal(
    (await approve({}, {...policy, policy: 'read-only'}))?.decision,
    'deny',
  );

  const gate = await approve({}, policy);
  assert.ok(gate && gate.decision === 'allow');
  const approved = {...ctx, approved: gate.action};
  assert.equal((await write.run({}, {...approved, subagent: true})).ok, false);
  const script = runScriptTool({namespaces: [{name: 'fixture', tools}]});
  const nested = await script.run(
    {title: 'test', code: `return await call('fixture', 'late', {})`},
    ctx,
  );

  assert.match(nested.output, /Unknown tool/);
  assert.deepEqual(calls, []);
  assert.equal((await write.run({}, approved)).ok, true);
  assert.equal((await write.run({}, approved)).ok, false);
  assert.equal(
    (await tools.lookup!.run({}, {...ctx, subagent: true})).ok,
    true,
  );

  assert.deepEqual(calls, ['write', 'lookup']);
});

test('startup overlaps servers, aborts pending requests and enforces a discovery deadline', async t => {
  const http = createServer();
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => {
    http.closeAllConnections();
    http.close();
  });

  const address = http.address();
  assert.ok(address && typeof address === 'object');
  const server: RunServer = {
    name: 'fixture',
    config: {url: `http://127.0.0.1:${address.port}`},
    required: true,
    timeoutMs: 3000,
    grants: new Map([['lookup', 'read']]),
    requiredTools: [],
    secrets: [],
    unavailable: false,
  };

  const controller = new AbortController();
  let requests = 0;
  http.on('request', () => {
    if (++requests === 2) controller.abort();
  });

  await assert.rejects(
    connectRunMcp(
      [server, {...server, name: 'other'}],
      controller.signal,
      assert.fail,
    ),
    /cancelled/,
  );

  assert.equal(requests, 2);
  await assert.rejects(
    connectRunMcp([{...server, timeoutMs: 100}], undefined, assert.fail),
    /timed out/,
  );
});
