import {defineCase} from '../case.ts';

/** From n8n PR 30540. */
export default defineCase({
  id: 'n8n-crypto-encrypt-decrypt',
  title: 'Encrypt and decrypt in the Crypto node',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '60b5aa643dfaafce021a17f6c3f746fb1a7ceeb3'},
  source: 'https://github.com/n8n-io/n8n/pull/30540',
  // The whole workspace: n8n-workflow imports a type from a package it doesn't declare, so a filtered install can't build it.
  setup: [
    'pnpm install --frozen-lockfile',
    'pnpm --filter "n8n-nodes-base^..." build',
  ],
  prompt: `I want to encrypt values in a workflow before I store them, and decrypt them later. The Crypto node can hash, sign and generate, but it can't encrypt. Add Encrypt and Decrypt actions to version 2 of the node (\`packages/nodes-base/nodes/Crypto/v2\`).

Parameters for both actions (\`action\` is \`encrypt\` or \`decrypt\`):

- \`mode\`: \`symmetric\` (a passphrase, the default) or \`asymmetric\` (RSA).
- \`cipher\`, in symmetric mode only: \`aes-256-gcm\` (the default), \`aes-192-gcm\`, \`aes-128-gcm\` or \`chacha20-poly1305\`.
- \`value\`: the text to encrypt, or the encrypted text to decrypt.
- \`dataPropertyName\`: where to write the result, \`data\` by default.

The keys come from the existing Crypto credential, which gets three new secret fields: \`encryptionPassphrase\`, \`encryptionPublicKey\` and \`encryptionPrivateKey\` (both PEM).

How it should behave:

- Encrypted output is one standard base64 string holding everything needed to decrypt it except the passphrase or key.
- Encrypting the same text twice with a passphrase gives different output, and the encryption key is derived from the passphrase in a way that resists guessing.
- Decrypting with the wrong passphrase, key or cipher, or a payload that was changed, always fails. It never returns wrong text.
- RSA uses OAEP with SHA-256.
- Failures are \`NodeOperationError\`s. A missing key is reported before anything else, with a message that contains "No encryption passphrase set", "No encryption public key set" or "No encryption private key set". Text too long for the RSA key gives a message that contains "Plaintext is too large".
`,
  leakTerms: ['30540', 'a5f90bf5', 'NODE-5058', 'SYMMETRIC_FORMAT_VERSION'],
  reference: 'a5f90bf56458fd67f76854ec38e753d92bc9174d',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: 'a5f90bf56458fd67f76854ec38e753d92bc9174d',
      files: ['packages/nodes-base/nodes/Crypto/v2/test/Crypto.node.test.ts'],
      command: `cd packages/nodes-base && pnpm exec jest nodes/Crypto/v2/test/Crypto.node.test.ts -t '^(?!.*(ciphertext is truncated|unsupported ciphertext version))'`,
      report: 'exit-code',
    },
  },
});
