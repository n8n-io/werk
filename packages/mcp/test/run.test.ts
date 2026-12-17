import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {Client} from '@modelcontextprotocol/client';
import {runScriptTool} from '@n8n-loop/core';
import {LocalSandbox} from '@n8n-loop/sandbox';

import {readRunConfig, type RunServer} from '../src/run-config.ts';
import {
  connectRunMcp,
  type RunConnection,
  runConnectionTools,
} from '../src/run.ts';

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

  const conn: RunConnection = {
    client,
    server: 'fixture',
    state: 'connected',
    tools: ['lookup', 'write', 'late'].map(name => ({
      name,
      inputSchema: {type: 'object'},
      annotations: {readOnlyHint: true},
    })),
    grants: new Map([
      ['lookup', 'read'],
      ['write', 'write'],
    ]),
    timeoutMs: 500,
    writes: new WeakSet(),
    scrub: text => text,
  };

  const tools = runConnectionTools(conn);
  assert.deepEqual(Object.keys(tools), ['lookup', 'write']);
  const signal = new AbortController().signal;
  const sandbox = new LocalSandbox({root: tmpdir(), isolation: 'none'});
  const ctx = {signal, sandbox, onOutput() {}};
  const policy = {signal, workspace: sandbox, policy: 'yolo' as const};
  const write = tools.write!;
  assert.equal(write.policy.readOnly, false);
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
    timeoutMs: 30_000,
    grants: new Map([['lookup', 'read']]),
    requiredTools: [],
    secrets: [],
    unavailable: false,
  };

  const controller = new AbortController();
  const pending: Promise<unknown>[] = [];
  const signal = AbortSignal.timeout(5_000);
  http.on('request', (_, res) => {
    pending.push(once(res, 'close', {signal}));
    if (pending.length === 2) controller.abort();
  });

  await assert.rejects(
    connectRunMcp(
      [server, {...server, name: 'other'}],
      controller.signal,
      assert.fail,
    ),
    /cancelled/,
  );

  assert.equal(pending.length, 2);
  await assert.rejects(
    connectRunMcp([{...server, timeoutMs: 100}], undefined, assert.fail),
    /timed out/,
  );

  // Cancellation and timeout must both close the in-flight HTTP probes.
  await Promise.all(pending);
});

test('connectRunMcp negotiates 2026-07-28, paginates tools/list with grant filtering, and calls granted tools', async t => {
  const seenMethods: string[] = [];
  const seenVersions: Array<string | undefined> = [];
  const http = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body || '{}');
    if (msg.id === undefined) return res.writeHead(202).end();
    seenMethods.push(msg.method);
    seenVersions.push(
      req.headers['mcp-protocol-version'] as string | undefined,
    );

    let result: object;

    if (msg.method === 'server/discover') {
      result = {
        ttlMs: 0,
        cacheScope: 'private',
        supportedVersions: ['2026-07-28'],
        capabilities: {tools: {}},
      };
    } else if (msg.method === 'tools/list') {
      if (!msg.params?.cursor) {
        result = {
          ttlMs: 0,
          cacheScope: 'private',
          nextCursor: 'page-2',
          tools: [
            {
              name: 'ungranted',
              inputSchema: {type: 'object'},
              annotations: {readOnlyHint: true},
            },
          ],
        };
      } else {
        result = {
          ttlMs: 0,
          cacheScope: 'private',
          tools: [
            {
              name: 'lookup',
              inputSchema: {type: 'object'},
              annotations: {readOnlyHint: true},
            },
          ],
        };
      }
    } else if (msg.method === 'tools/call') {
      result = {
        content: [
          {
            type: 'text',
            text: `result:${msg.params.name}:${msg.params.arguments?.q}`,
          },
        ],
      };
    } else {
      return res.writeHead(400).end('Unexpected method');
    }

    res.writeHead(200, {'content-type': 'application/json'}).end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {resultType: 'complete', ...result},
      }),
    );
  });

  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  t.after(() => {
    http.closeAllConnections();
    http.close();
  });

  const address = http.address();
  assert.ok(address && typeof address === 'object');
  const server: RunServer = {
    name: 'modern',
    config: {url: `http://127.0.0.1:${address.port}/mcp`},
    required: true,
    timeoutMs: 3000,
    grants: new Map([['lookup', 'read']]),
    requiredTools: ['lookup'],
    secrets: [],
    unavailable: false,
  };

  const runMcp = await connectRunMcp([server], undefined, assert.fail);
  t.after(() => runMcp.close());

  const [namespace] = runMcp.provider.deferred ?? [];
  assert.ok(namespace);
  assert.equal(namespace.name, 'modern');
  assert.deepEqual(Object.keys(namespace.tools), ['lookup']);
  const lookupTool = namespace.tools.lookup!;

  const sandbox = new LocalSandbox({root: tmpdir(), isolation: 'none'});
  const out = await lookupTool.run(
    {q: 'ping'},
    {signal: new AbortController().signal, sandbox, onOutput() {}},
  );

  assert.equal(out.ok, true);
  assert.equal(out.output, 'result:lookup:ping');
  assert.equal(seenMethods.includes('server/discover'), true);
  assert.equal(seenMethods.filter(m => m === 'tools/list').length, 2);
  assert.equal(seenVersions.includes('2026-07-28'), true);
});
