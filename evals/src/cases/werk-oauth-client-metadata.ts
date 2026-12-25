import {defineCase} from '../case.ts';

/** From werk commit acabddce, which had no issue. */
export default defineCase({
  id: 'werk-oauth-client-metadata',
  title: 'Sign in to MCP servers with a client metadata document',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/werk', base: '2db636169c4720080b42e608e4f90d17e0071440'},
  source:
    'https://github.com/n8n-io/werk/commit/acabddce3290daa55f5eba584189b5101634669a',
  setup: ['pnpm install --frozen-lockfile'],
  prompt: `Some MCP servers have an authorization server that doesn't let clients register themselves. It accepts an OAuth Client ID Metadata Document instead: the client's id is a URL, and the document at that URL describes the client. Loop can't sign in to those servers. Support it.

**Publish the document.** The server (\`apps/server\`) answers \`GET /oauth/mcp/client-metadata.json\` without a session, with status 200, content type exactly \`application/json\`, and this fixed JSON, whatever host the request came in on:

\`\`\`json
{
  "client_id": "https://n8n-loop-804240560056.europe-west1.run.app/oauth/mcp/client-metadata.json",
  "client_name": "n8n Loop",
  "client_uri": "https://n8n-loop-804240560056.europe-west1.run.app",
  "redirect_uris": [
    "http://127.0.0.1:33418/oauth/callback",
    "https://n8n-loop-804240560056.europe-west1.run.app/oauth/mcp/callback"
  ],
  "grant_types": ["authorization_code", "refresh_token"],
  "response_types": ["code"],
  "token_endpoint_auth_method": "none"
}
\`\`\`

**Use it to sign in.** The MCP SDK does this by itself when the auth provider has a \`clientMetadataUrl\` and the authorization server says it supports it. Add that to \`OAuthProvider\` in \`packages/mcp/src/oauth.ts\`:

- It is the document's URL when the provider's redirect is one of the two in the document. The desktop callback also counts on any other port, because a different one is used when 33418 is taken. For any other redirect it is undefined.
- A client that was registered and saved earlier, or one that is preset, still comes first. Servers that don't support these documents still get a registration as they do now.

Signing in, the token exchange and later refreshes must all work this way without the client ever registering.
`,
  leakTerms: ['#51', 'acabddce', 'CIMD', 'MCP_CLIENT_METADATA', 'LOOP_ORIGIN'],
  reference: 'acabddce3290daa55f5eba584189b5101634669a',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: 'acabddce3290daa55f5eba584189b5101634669a',
      files: [
        'apps/server/test/server.test.ts',
        'packages/mcp/test/clients.test.ts',
        'packages/mcp/test/oauth-refresh.test.ts',
        'packages/mcp/test/oauth-server.ts',
      ],
      command: `(cd apps/server && node --import tsx --import @n8n-loop/host/raw-loader --test test/server.test.ts) && cd packages/mcp && node --import tsx --test test/clients.test.ts test/oauth-refresh.test.ts`,
      report: 'exit-code',
    },
  },
});
