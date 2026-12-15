import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';

interface Gate {
  reached: Promise<void>;
  markReached: () => void;
  released: Promise<void>;
  release: () => void;
}

function gate(): Gate {
  let markReached!: () => void;
  let release!: () => void;
  const reached = new Promise<void>(resolve => (markReached = resolve));
  const released = new Promise<void>(resolve => (release = resolve));

  return {reached, markReached, released, release};
}

export interface OAuthTestServer {
  url: string;
  registrations: number;
  tokenRequests: string[];
  authenticatedRequests: number;
  hold(pathname: string): {reached: Promise<void>; release: () => void};
  close(): Promise<void>;
}

/** An MCP server behind OAuth: discovery, registration and token endpoints, with any endpoint holdable. */
export async function startOAuthServer(): Promise<OAuthTestServer> {
  const gates = new Map<string, Gate>();
  let base = '';

  const state: OAuthTestServer = {
    url: '',
    registrations: 0,
    tokenRequests: [],
    authenticatedRequests: 0,
    hold(pathname) {
      const g = gate();
      gates.set(pathname, g);

      return {reached: g.reached, release: g.release};
    },
    close: () =>
      new Promise<void>(resolve => {
        http.closeAllConnections();
        http.close(() => resolve());
      }),
  };

  const json = (
    res: import('node:http').ServerResponse,
    status: number,
    body: unknown,
  ) =>
    res
      .writeHead(status, {'content-type': 'application/json'})
      .end(JSON.stringify(body));

  const http = createServer((req, res) => {
    let raw = '';
    req.on('data', c => (raw += c));

    req.on('end', async () => {
      const pathname = new URL(req.url ?? '/', base).pathname;
      const g = gates.get(pathname);

      if (g) {
        gates.delete(pathname);
        g.markReached();
        await g.released;
      }

      if (pathname.startsWith('/.well-known/oauth-protected-resource'))
        return json(res, 200, {
          resource: `${base}/mcp`,
          authorization_servers: [base],
        });

      if (pathname.startsWith('/.well-known/oauth-authorization-server'))
        return json(res, 200, {
          issuer: base,
          authorization_endpoint: `${base}/authorize`,
          token_endpoint: `${base}/token`,
          registration_endpoint: `${base}/register`,
          response_types_supported: ['code'],
          grant_types_supported: ['authorization_code', 'refresh_token'],
          code_challenge_methods_supported: ['S256'],
          token_endpoint_auth_methods_supported: ['none'],
        });

      if (pathname === '/register') {
        state.registrations++;

        return json(res, 201, {
          ...JSON.parse(raw || '{}'),
          client_id: `client-${state.registrations}`,
        });
      }

      if (pathname === '/token') {
        state.tokenRequests.push(new URLSearchParams(raw).get('grant_type')!);

        return json(res, 200, {
          access_token: 'access-1',
          token_type: 'Bearer',
          refresh_token: 'refresh-1',
        });
      }

      if (pathname === '/mcp') {
        if (req.headers.authorization !== 'Bearer access-1')
          return res
            .writeHead(401, {'content-type': 'text/plain'})
            .end('No token provided');

        state.authenticatedRequests++;
        const msg = JSON.parse(raw || '{}') as {id?: number; method?: string};
        if (msg.id === undefined) return res.writeHead(202).end();

        const result =
          msg.method === 'initialize'
            ? {
                protocolVersion: '2025-06-18',
                capabilities: {tools: {}},
                serverInfo: {name: 'oauth-fixture', version: '1'},
              }
            : {tools: [{name: 'ping', inputSchema: {type: 'object'}}]};

        return json(res, 200, {jsonrpc: '2.0', id: msg.id, result});
      }

      res.writeHead(404).end();
    });
  });

  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  state.url = `${base}/mcp`;

  return state;
}
