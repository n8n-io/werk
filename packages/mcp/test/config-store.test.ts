import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  DocumentMcpConfig,
  ExternalOAuthCallback,
  McpService,
  type McpDocument,
} from '../src/index.ts';

function doc(): McpDocument & {text?: string} {
  const d: McpDocument & {text?: string} = {
    read: () => d.text,
    write: text => {
      d.text = text;
    },
  };

  return d;
}

const saved = (text: string | undefined) =>
  Object.keys(
    (JSON.parse(text ?? '{}') as {mcpServers?: object}).mcpServers ?? {},
  ).sort();

function secretSetup(allowLocal = true) {
  const account = doc();
  const values = new Map([
    ['N8N_INSTANCE_URL', 'localhost:5678'],
    ['N8N_MCP_TOKEN', 'token'],
    ['OTHER', 'unrelated'],
  ]);

  const service = new McpService({
    config: new DocumentMcpConfig(account, 'mcp/servers.json', {allowLocal}),
    allowLocal,
    secrets: {
      names: () => [...values.keys()],
      get: name => values.get(name),
      set: (name, value) =>
        value === null ? values.delete(name) : values.set(name, value),
    },
  });

  const n8n = {
    url: '${N8N_INSTANCE_URL}/mcp-server/http',
    headers: {Authorization: 'Bearer ${N8N_MCP_TOKEN}'},
  };

  account.text = JSON.stringify({mcpServers: {n8n}});

  return {account, service, n8n, values};
}

test('Edit can show the saved n8n base URL without expanding tokens or arbitrary configs', () => {
  const {service, account, values, n8n} = secretSetup();
  account.text = JSON.stringify({
    mcpServers: {n8n, other: {url: 'https://example.org/${OTHER}'}},
  });

  assert.equal(service.server('n8n')?.n8nInstanceUrl, 'localhost:5678');
  assert.deepEqual(service.server('n8n')?.config, n8n);
  assert.equal(service.server('other')?.n8nInstanceUrl, undefined);
  values.set('N8N_INSTANCE_URL', 'https://user:pass@example.org');
  assert.equal(service.server('n8n')?.n8nInstanceUrl, undefined);
});

test('local n8n discovery only suggests a clean HTTPS MCP resource and never follows redirects', async t => {
  const {service, values} = secretSetup();
  let resource = 'https://public.example.org/sub/mcp-server/http';
  const probe = t.mock.method(
    globalThis,
    'fetch',
    async (url: string | URL, init: RequestInit) => {
      assert.equal(new URL(url).origin, 'http://localhost:5678');
      assert.equal(init.redirect, 'error');
      assert.equal(init.credentials, 'omit');
      assert.equal(new Headers(init.headers).has('Authorization'), false);

      return Response.json({
        resource,
        authorization_servers: ['https://public.example.org'],
      });
    },
  );

  assert.equal(
    await service.discoverN8n('localhost:5678'),
    'https://public.example.org/sub',
  );

  assert.equal(probe.mock.callCount(), 1);
  assert.equal(values.get('N8N_INSTANCE_URL'), 'localhost:5678');

  for (const input of [
    'https://example.org',
    'localhost.example.org:5678',
    'http://user:pass@localhost:5678',
  ]) {
    assert.equal(await service.discoverN8n(input), undefined);
  }

  assert.equal(
    await secretSetup(false).service.discoverN8n('localhost:5678'),
    undefined,
  );

  assert.equal(probe.mock.callCount(), 1);

  for (resource of [
    'http://external.example/mcp-server/http',
    'https://example.org/wrong',
    'https://example.org/mcp-server/http?x=1',
    'https://user:pass@example.org/mcp-server/http',
  ]) {
    assert.equal(await service.discoverN8n('localhost:5678'), undefined);
  }
});

test('removing n8n makes setup ask for the URL and token again', async () => {
  const {service, n8n} = secretSetup();
  await service.handle({type: 'mcp.remove', name: 'n8n'});
  assert.deepEqual(service.view().secrets, ['OTHER']);
  assert.deepEqual(service.missingSecrets(n8n), [
    'N8N_INSTANCE_URL',
    'N8N_MCP_TOKEN',
  ]);
});

test('removal preserves secrets used by disabled or hidden servers', async () => {
  const {account, service, n8n, values} = secretSetup(false);
  account.text = JSON.stringify({
    mcpServers: {
      n8n,
      disabled: {url: n8n.url, disabled: true},
      local: {command: 'node', env: {TOKEN: '${N8N_MCP_TOKEN}'}},
    },
  });

  await service.handle({type: 'mcp.remove', name: 'n8n'});
  assert.equal(values.size, 3);
  await service.handle({type: 'mcp.remove', name: 'disabled'});
  assert.deepEqual([...values.keys()], ['N8N_MCP_TOKEN', 'OTHER']);
});

test('failed removal keeps the saved values', async () => {
  const {account, service, values} = secretSetup();

  account.write = () => {
    throw new Error('write failed');
  };

  await assert.rejects(
    service.handle({type: 'mcp.remove', name: 'n8n'}),
    /write failed/,
  );

  assert.equal(values.size, 3);
});

test('single document stores both remote URL and local command servers', async () => {
  const account = doc();
  const service = new McpService({
    config: new DocumentMcpConfig(account, 'mcp/servers.json'),
  });

  await service.handle({
    type: 'mcp.save',
    name: 'notion',
    config: {url: 'https://mcp.notion.com/mcp'},
  });

  await service.handle({
    type: 'mcp.save',
    name: 'local',
    config: {command: 'node', args: ['server.mjs']},
  });

  assert.deepEqual(saved(account.text), ['local', 'notion']);
  assert.deepEqual(
    service
      .view()
      .servers.map(s => s.name)
      .sort(),
    ['local', 'notion'],
  );

  await service.handle({
    type: 'mcp.setDisabled',
    name: 'notion',
    disabled: true,
  });

  await service.handle({type: 'mcp.remove', name: 'local'});
  assert.deepEqual(saved(account.text), ['notion']);
  assert.equal(
    (JSON.parse(account.text!) as {mcpServers: {notion: {disabled?: boolean}}})
      .mcpServers.notion.disabled,
    true,
  );
});

test('cloud-only MCP hides existing local command servers on read, preserves them on write, and blocks adding new ones', async () => {
  const account = doc();
  account.text = JSON.stringify({
    mcpServers: {
      desktopLocal: {command: 'node', args: ['server.mjs']},
      linear: {url: 'https://mcp.linear.app/mcp'},
    },
  });

  const prevEnv = process.env.TEST_CLOUD_MCP_SECRET;
  process.env.TEST_CLOUD_MCP_SECRET = 'leaked-from-server';

  try {
    const service = new McpService({
      config: new DocumentMcpConfig(account, 'mcp/servers.json', {
        allowLocal: false,
      }),
      allowLocal: false,
      oauthCallback: new ExternalOAuthCallback(
        'https://loop.example.com/oauth/mcp/callback',
      ),
    });

    // Only remote servers are exposed to the cloud host.
    assert.deepEqual(
      service.view().servers.map(s => s.name),
      ['linear'],
    );

    // Adding a local command server is rejected.
    await assert.rejects(
      service.handle({
        type: 'mcp.save',
        name: 'local',
        config: {command: 'echo', args: ['hi']},
      }),
      /remote URL server/,
    );

    // Saving a remote server preserves the hidden desktop stdio server in the single document.
    await service.handle({
      type: 'mcp.save',
      name: 'remote',
      config: {
        url: 'https://mcp.example.com/mcp',
        headers: {Authorization: 'Bearer ${TEST_CLOUD_MCP_SECRET}'},
      },
    });

    assert.deepEqual(saved(account.text), ['desktopLocal', 'linear', 'remote']);
    assert.deepEqual(
      service.missingSecrets({
        url: 'https://mcp.example.com/mcp',
        headers: {Authorization: 'Bearer ${TEST_CLOUD_MCP_SECRET}'},
      }),
      ['TEST_CLOUD_MCP_SECRET'],
    );

    const catalog = service.catalog();
    assert.ok(catalog.entries.length > 0);
    assert.ok(
      catalog.entries.every(e => Boolean(e.config.url)),
      'cloud catalog must only include remote URL servers',
    );

    await service.close();
  } finally {
    if (prevEnv === undefined) delete process.env.TEST_CLOUD_MCP_SECRET;
    else process.env.TEST_CLOUD_MCP_SECRET = prevEnv;
  }
});

test('async document writes are awaited and propagate errors', async () => {
  let stored: string | undefined;
  let shouldFail = false;

  const asyncDoc: McpDocument = {
    read: () => stored,
    write: async text => {
      await Promise.resolve();
      if (shouldFail) throw new Error('db write failed');
      stored = text;
    },
  };

  const service = new McpService({
    config: new DocumentMcpConfig(asyncDoc, 'mcp/servers.json'),
  });

  await service.handle({
    type: 'mcp.save',
    name: 'linear',
    config: {url: 'https://mcp.linear.app/mcp'},
  });

  assert.deepEqual(saved(stored), ['linear']);

  shouldFail = true;
  await assert.rejects(
    service.handle({
      type: 'mcp.save',
      name: 'notion',
      config: {url: 'https://mcp.notion.com/mcp'},
    }),
    /db write failed/,
  );

  assert.deepEqual(saved(stored), ['linear']);
});

test('ExternalOAuthCallback resolves matching state and rejects unknown or error callbacks', async () => {
  const cb = new ExternalOAuthCallback(
    'https://loop.example.com/oauth/mcp/callback',
  );

  assert.equal(
    (await cb.reserve()).redirectUrl,
    'https://loop.example.com/oauth/mcp/callback',
  );

  const pending = cb.wait('state-1', 5_000);
  assert.equal(cb.receive(new URLSearchParams('state=wrong&code=x')), null);

  const ok = cb.receive(new URLSearchParams('state=state-1&code=abc123'));
  assert.equal(ok?.status, 200);
  assert.match(ok?.html ?? '', /Signed in/);
  assert.deepEqual(await pending, {code: 'abc123', iss: undefined});

  const denied = assert.rejects(cb.wait('state-2', 5_000), /access_denied/);
  const errRes = cb.receive(
    new URLSearchParams('state=state-2&error=access_denied'),
  );

  assert.equal(errRes?.status, 200);
  assert.match(errRes?.html ?? '', /didn't finish/);
  await denied;

  cb.close();
});

test('document-backed MCP config rejects non-object JSON instead of crashing on null', async () => {
  const account = doc();
  account.text = 'null';
  const store = new DocumentMcpConfig(account, 'mcp/servers.json');

  await assert.rejects(
    store.update(servers => {
      servers.warp = {url: 'https://app.warp.dev/api/v1/mcp/factory'};
    }),
    /isn't a JSON object/,
  );
});

test('concurrent failing writes do not leave phantom servers in memory', async () => {
  let cached: string | undefined;
  let persistCalls = 0;

  const asyncDoc: McpDocument = {
    read: () => cached,
    write: async text => {
      persistCalls += 1;
      await new Promise(resolve => setTimeout(resolve, 10));
      if (persistCalls > 0) throw new Error('db outage');
      cached = text;
    },
  };

  const store = new DocumentMcpConfig(asyncDoc, 'mcp/servers.json');

  const p1 = store.update(servers => {
    servers.alpha = {url: 'https://alpha.example.com/mcp'};
  });

  const p2 = store.update(servers => {
    servers.beta = {url: 'https://beta.example.com/mcp'};
  });

  await assert.rejects(p1, /db outage/);
  await assert.rejects(p2, /db outage/);

  assert.equal(persistCalls, 2);
  assert.equal(cached, undefined);
  assert.deepEqual(Object.keys(store.read().servers), []);
});

test('concurrent partial failure does not leak failed write into succeeding write', async () => {
  let stored: string | undefined;
  let calls = 0;

  const asyncDoc: McpDocument = {
    read: () => stored,
    write: async text => {
      const attempt = ++calls;
      await new Promise(resolve => setTimeout(resolve, 10));
      if (attempt === 1) throw new Error('first write failed');
      stored = text;
    },
  };

  const store = new DocumentMcpConfig(asyncDoc, 'mcp/servers.json');

  const p1 = store.update(servers => {
    servers.alpha = {url: 'https://alpha.example.com/mcp'};
  });

  const p2 = store.update(servers => {
    servers.beta = {url: 'https://beta.example.com/mcp'};
  });

  await assert.rejects(p1, /first write failed/);
  await p2;

  assert.deepEqual(saved(stored), ['beta']);
  assert.deepEqual(Object.keys(store.read().servers), ['beta']);
});

test('concurrent successful writes serialize without losing updates', async () => {
  let stored: string | undefined;

  const asyncDoc: McpDocument = {
    read: () => stored,
    write: async text => {
      await new Promise(resolve => setTimeout(resolve, 10));
      stored = text;
    },
  };

  const store = new DocumentMcpConfig(asyncDoc, 'mcp/servers.json');

  await Promise.all([
    store.update(servers => {
      servers.alpha = {url: 'https://alpha.example.com/mcp'};
    }),
    store.update(servers => {
      servers.beta = {url: 'https://beta.example.com/mcp'};
    }),
  ]);

  assert.deepEqual(saved(stored), ['alpha', 'beta']);
  assert.deepEqual(Object.keys(store.read().servers).sort(), ['alpha', 'beta']);
});

test('cloud-only MCP rejects name collision with hidden local stdio server instead of clobbering it', async () => {
  const account = doc();
  account.text = JSON.stringify({
    mcpServers: {
      github: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
      },
      linear: {url: 'https://mcp.linear.app/mcp'},
    },
  });

  const service = new McpService({
    config: new DocumentMcpConfig(account, 'mcp/servers.json', {
      allowLocal: false,
    }),
    allowLocal: false,
  });

  await assert.rejects(
    service.handle({
      type: 'mcp.save',
      name: 'github',
      config: {url: 'https://api.githubcopilot.com/mcp/'},
    }),
    /local command MCP server named "github" already exists/,
  );

  // The hidden desktop stdio server remains intact in storage.
  const persisted = JSON.parse(account.text ?? '{}') as {
    mcpServers: Record<string, {command?: string; url?: string}>;
  };

  assert.equal(persisted.mcpServers.github?.command, 'npx');
  assert.equal(persisted.mcpServers.github?.url, undefined);
  assert.deepEqual(Object.keys(persisted.mcpServers).sort(), [
    'github',
    'linear',
  ]);

  await service.close();
});

test('ExternalOAuthCallback refuses a callback for a sign-in that was cancelled', async () => {
  const cb = new ExternalOAuthCallback(
    'https://loop.example.com/oauth/mcp/callback',
  );

  const controller = new AbortController();
  const waiting = assert.rejects(
    cb.wait('state-1', 5_000, controller.signal),
    /cancelled/,
  );

  controller.abort();
  await waiting;
  assert.equal(
    cb.receive(new URLSearchParams('state=state-1&code=abc123')),
    null,
  );

  await assert.rejects(
    cb.wait('state-2', 5_000, AbortSignal.abort()),
    /cancelled/,
  );
});
