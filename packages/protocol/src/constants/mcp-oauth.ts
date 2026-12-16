/** The public client ID is stable even when the token proxy for preset clients is disabled or overridden. */
const LOOP_ORIGIN = 'https://n8n-loop-804240560056.europe-west1.run.app';
export const DEFAULT_OAUTH_BROKER_URL = `${LOOP_ORIGIN}/oauth/mcp`;
export const MCP_OAUTH_CALLBACK_PATH = '/oauth/mcp/callback';
export const MCP_CLIENT_METADATA_PATH = '/oauth/mcp/client-metadata.json';
export const DESKTOP_OAUTH_REDIRECT_URI =
  'http://127.0.0.1:33418/oauth/callback';

/** Served as-is, without credentials, request headers or deployment-specific redirects. */
export const MCP_CLIENT_METADATA = {
  client_id: `${LOOP_ORIGIN}${MCP_CLIENT_METADATA_PATH}`,
  client_name: 'n8n Loop',
  client_uri: LOOP_ORIGIN,
  redirect_uris: [
    DESKTOP_OAUTH_REDIRECT_URI,
    `${LOOP_ORIGIN}${MCP_OAUTH_CALLBACK_PATH}`,
  ],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
};
