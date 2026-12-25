import {defineCase} from '../case.ts';

const pkg = 'packages/nodes-base';

/** From n8n issue 41029, fixed in 13810f78. */
export default defineCase({
  id: 'n8n-crypto-raw-decrypt',
  title: 'Crypto node corrupts raw bytes from asymmetric decryption',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '8c6872d274a2e7761de7aeafc8d6f26be275b88e'},
  source: 'https://github.com/n8n-io/n8n/issues/41029',
  setup: [
    'pnpm install --frozen-lockfile --filter "n8n-nodes-base..."',
    'pnpm --filter "n8n-nodes-base^..." build',
  ],
  prompt: `MS Graph API has a Subscription endpoint to receive email messages with their content. The content is encrypted: to read it, you first decrypt \`body.dataKey\` with your private key (asymmetric mode), then decrypt \`body.data\` with the symmetric key from that first step. That key is raw bytes.

The Crypto node decrypts the symmetric key successfully, but it outputs the result as a UTF-8 string. The key is raw bytes, not text, so the node returns a corrupted key, and it can't be used for the second step.

To reproduce:

1. Create a PEM key and certificate pair (self-signed is fine).
2. Create an MS Graph subscription with \`includeResourceData: true\`.
3. Receive a message for the subscription.
4. Decrypt its \`dataKey\` with the Crypto node in asymmetric mode (RSA-OAEP with SHA-1).

The decryption works, but the data is corrupted.

Expected: asymmetric decryption returns the decrypted data in a form that doesn't lose anything. Output that is valid UTF-8 text should still come back as that text, as it does today; anything else should come back as base64.
`,
  leakTerms: ['41029', '41061', '13810f78', 'NODE-6182', 'isUtf8'],
  reference: '13810f78b59d23ff4f0cf3bffd47a090310e4d36',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: '13810f78b59d23ff4f0cf3bffd47a090310e4d36',
      files: [`${pkg}/nodes/Crypto/v2/test/Crypto.node.test.ts`],
      command: `cd ${pkg} && pnpm exec vitest run nodes/Crypto/v2/test/Crypto.node.test.ts`,
      report: 'exit-code',
    },
  },
});
