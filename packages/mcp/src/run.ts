import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {
  DEFAULT_INHERITED_ENV_VARS,
  StdioClientTransport,
} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {ListToolsResultSchema} from '@modelcontextprotocol/sdk/types.js';
import type {ToolNamespace, ToolProvider} from '@n8n-loop/core';
import {mcpToolName} from '@n8n-loop/protocol';

import {type Connection, connectionTools} from './manager.ts';
import type {RunServer} from './run-config.ts';

export interface RunMcp {
  provider: ToolProvider;
  assertReady(): void;
  close(): Promise<void>;
  secrets: string[];
}

function transportFor({config}: RunServer) {
  if (config.command) {
    // The SDK merges its defaults even with an explicit env. Shadow them
    // with undefined, which Node's spawn omits rather than passing as ''.
    const env = Object.fromEntries(
      [...DEFAULT_INHERITED_ENV_VARS, 'NODE_V8_COVERAGE'].map(key => [
        key,
        undefined,
      ]),
    ) as unknown as Record<string, string>;

    return new StdioClientTransport({
      command: config.command,
      args: config.args,
      env: {...env, ...config.env},
      stderr: 'ignore',
    });
  }

  if (!config.url) throw new Error('Missing MCP URL.');

  return new StreamableHTTPClientTransport(new URL(config.url), {
    requestInit: {headers: config.headers},
    fetch: (url, init) =>
      fetch(url, {
        ...init,
        redirect: 'error',
        ...(init?.method === 'DELETE' && {signal: AbortSignal.timeout(500)}),
      }),
    reconnectionOptions: {
      maxRetries: 0,
      initialReconnectionDelay: 0,
      maxReconnectionDelay: 0,
      reconnectionDelayGrowFactor: 1,
    },
  });
}

/** Scrub both keys and values before the schema reaches the catalog. */
function clean(value: unknown, scrub: (text: string) => string): unknown {
  if (typeof value === 'string') return scrub(value);
  if (Array.isArray(value)) return value.map(item => clean(item, scrub));
  if (!value || typeof value !== 'object') return value;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      scrub(key),
      clean(item, scrub),
    ]),
  );
}

async function discover(
  server: RunServer,
  conn: Connection,
  signal: AbortSignal,
) {
  if (!conn.client || !conn.runAccess) throw new Error();
  const client = conn.client;
  const {grants, scrub} = conn.runAccess;
  const options = {timeout: server.timeoutMs};
  await client.connect(transportFor(server), options);
  if (!client.getServerCapabilities()?.tools) return;

  // Don't compile server-provided output validators for ungranted tools.
  let cursor: string | undefined;

  do {
    signal.throwIfAborted();
    const page = await client.request(
      {method: 'tools/list', params: cursor ? {cursor} : {}},
      ListToolsResultSchema,
      options,
    );

    for (const {name, description, title, inputSchema} of page.tools) {
      if (!grants.has(name) || name !== scrub(name)) continue;
      conn.tools.push({
        name,
        description: scrub(description || title || ''),
        inputSchema: clean(inputSchema, scrub) as typeof inputSchema,
      });
    }

    cursor = page.nextCursor;
  } while (cursor);
}

/** One static catalog per run. No desktop state, sign-in, or late discovery. */
export async function connectRunMcp(
  servers: RunServer[],
  signal: AbortSignal | undefined,
  warn: (message: string) => void,
): Promise<RunMcp> {
  const secrets = [
    ...new Set(servers.flatMap(s => s.secrets).filter(Boolean)),
  ].sort((a, b) => b.length - a.length);

  const scrub = (text: string) => {
    for (const secret of secrets) text = text.replaceAll(secret, '[redacted]');

    return text;
  };

  const requiredConnections: Connection[] = [];

  const assertReady = () => {
    if (requiredConnections.some(conn => conn.state !== 'connected'))
      throw new Error('A required MCP server disconnected during setup.');
  };

  const lifetime = new AbortController();
  const stops: (() => Promise<void>)[] = [];

  const close = async () => {
    signal?.removeEventListener('abort', close);
    lifetime.abort();
    await Promise.all(stops.map(stop => stop()));
  };

  const start = async (
    server: RunServer,
  ): Promise<ToolNamespace | undefined> => {
    const {name, required, requiredTools, timeoutMs} = server;
    const client = new Client({name: 'rokura', version: '0.1.0'});
    const conn: Connection = {
      server: name,
      hash: '',
      state: 'starting',
      tools: [],
      skillsExtension: false,
      skills: [],
      ready: Promise.resolve(),
      client,
      runAccess: {
        grants: new Map(server.grants),
        timeoutMs,
        writes: new WeakSet(),
        scrub,
      },
    };

    client.onclose = () => {
      conn.state = 'error';
    };

    let closing: Promise<void> | undefined;

    const stop = () => {
      conn.state = 'error';

      return (closing ??= (async () => {
        const transport = client.transport;
        if (
          transport instanceof StreamableHTTPClientTransport &&
          transport.sessionId
        )
          await transport.terminateSession().catch(() => {});
        await client.close().catch(() => {});
      })());
    };

    stops.push(stop);

    // One deadline spans spawning, initialization and *all* pages, including
    // transport work (such as notifications) outside SDK request timeouts.
    const deadline = AbortSignal.timeout(timeoutMs);
    const startup = AbortSignal.any([lifetime.signal, deadline]);
    let failure = 'failed to connect or list tools';

    try {
      if (server.unavailable || scrub(name) !== name) {
        failure = 'configuration unavailable';
      } else {
        await Promise.race([
          discover(server, conn, startup),
          new Promise<never>((_, reject) => {
            startup.addEventListener('abort', () => reject(new Error()), {
              once: true,
            });
          }),
        ]);

        startup.throwIfAborted();
        if (conn.state !== 'starting') throw new Error();
        conn.state = 'connected';
        const tools = connectionTools(conn);
        const missing = requiredTools.filter(
          tool => !Object.hasOwn(tools, tool),
        );

        if (!missing.length && Object.keys(tools).length) {
          if (required) requiredConnections.push(conn);

          return Object.freeze({
            name,
            exactNames: true,
            summary: 'MCP server',
            tools: Object.freeze(tools),
            displayName: (tool: string) => mcpToolName(name, tool),
          });
        }

        failure = missing.length
          ? `missing required tools: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? ', …' : ''}`
          : 'no granted tools available';
      }
    } catch {
      if (deadline.aborted) failure = 'startup timed out';
    }

    await stop();
    if (lifetime.signal.aborted) throw new Error('MCP startup cancelled.');
    const message = scrub(`MCP server "${name}": ${failure}.`);
    if (required || requiredTools.length) throw new Error(message);
    warn(message);
  };

  if (signal?.aborted) throw new Error('MCP startup cancelled.');
  signal?.addEventListener('abort', close, {once: true});

  try {
    const results = await Promise.all(servers.map(start));
    if (lifetime.signal.aborted) throw new Error('MCP startup cancelled.');
    const deferred = results.filter(ns => ns !== undefined);
    Object.freeze(deferred);
    const provider: ToolProvider = Object.freeze({
      tools: Object.freeze({}),
      deferred,
      sections: [
        {
          slot: 'app' as const,
          title: 'Run-scoped MCP',
          body: 'Only listed tools are available. MCP settings and sign-in are disabled. Use exact native names; report unavailable tools rather than attempting to connect.',
        },
      ],
    });

    assertReady();

    return {provider, assertReady, close, secrets: [...secrets]};
  } catch (error) {
    await close();
    throw error;
  }
}
