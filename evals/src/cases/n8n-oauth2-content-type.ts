import {defineCase} from '../case.ts';

const pkg = 'packages/@n8n/client-oauth2';
const test = `${pkg}/test/client-oauth2.test.ts`;

/** From n8n issue 30345, fixed in a3a0a501 (PR 33018). */
export default defineCase({
  id: 'n8n-oauth2-content-type',
  title: 'OAuth2 token responses with a non-JSON content type',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '1e687298c7c621fb7b7f52af78237f62446a7565'},
  source: 'https://github.com/n8n-io/n8n/issues/30345',
  setup: [
    'pnpm install --frozen-lockfile --filter "@n8n/client-oauth2..."',
    // The Vitest config the package's tests load is built, not source.
    'pnpm --filter "@n8n/client-oauth2^..." build',
  ],
  prompt: `I'm building workflows against a provider's API with a Generic OAuth2 credential (authorization code), and the credential keeps expiring. I can authorize at first, but after the access token expires (an hour) I get:

\`\`\`
Authorization failed - please check your credentials
Unsupported content type: text/plain; charset=utf-8
Error code 401
\`\`\`

The token should refresh, but it doesn't. Retriggering the workflow doesn't help. If I go into credentials and hit "reconnect", the next executions work for another hour.

The provider's token endpoint returns a valid JSON token body, but labels it \`text/plain; charset=utf-8\`. It sends its error responses (for example when it rejects a refresh token) the same way, and those fail with the same \`Unsupported content type\` error, so I never see the provider's actual OAuth2 error.

Expected: a JSON body with a non-JSON \`Content-Type\` works the same as the same body labelled as JSON, for token responses and for error responses. Correctly labelled responses work as they do now, and a body that really isn't JSON still gives a clear error.
`,
  leakTerms: ['30345', '33018', 'IAM-693', 'a3a0a501', 'Jobber', 'RFC 6749'],
  reference: 'a3a0a501daff4f40ac45d866ba8c52a57fe116ed',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: 'a3a0a501daff4f40ac45d866ba8c52a57fe116ed',
      files: [test],
      command: `cd ${pkg} && pnpm exec vitest run test/client-oauth2.test.ts --reporter=json --outputFile=/tmp/grade/report.json`,
      report: 'vitest-json',
      // The fix also reworded the error for non-JSON bodies; the prompt can't ask for that exact wording.
      notGraded: [
        "ClientOAuth2 accessTokenRequest should report a body preview for non-JSON content type 'application/xml'",
        "ClientOAuth2 accessTokenRequest should report a body preview for non-JSON content type 'text/html'",
        "ClientOAuth2 accessTokenRequest should report a body preview for non-JSON content type 'text/plain'",
        'ClientOAuth2 accessTokenRequest should throw ResponseError when application/json response contains invalid JSON',
      ],
    },
  },
});
