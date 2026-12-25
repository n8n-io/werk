import {defineCase} from '../case.ts';

const pkg = 'packages/workflow';

/** From n8n issue 43290, fixed in de4c0528. */
export default defineCase({
  id: 'n8n-idn-domain-allowlist',
  title: 'Credential domain allowlist with non-ASCII domains',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '765740d4cf04cecb5d43c87972834af03bad7c0e'},
  source: 'https://github.com/n8n-io/n8n/issues/43290',
  setup: [
    'pnpm install --frozen-lockfile --filter "n8n-workflow..."',
    'pnpm --filter "n8n-workflow^..." build',
  ],
  prompt: `A credential that restricts where it may be used (\`Allowed HTTP Request Domains\` set to *Specific Domains*) blocks every request to a host whose allowlist entry is written with non-ASCII characters.

To reproduce:

1. Create an HTTP Request credential and set **Allowed HTTP Request Domains** to *Specific Domains*.
2. Enter \`münchen.de\` as the allowed domain.
3. Send a request to \`https://münchen.de/\` with that credential.

The request fails with \`Domain not allowed: This credential is restricted from accessing münchen.de. Only the following domains are allowed: münchen.de\`. The same happens with a wildcard entry such as \`*.münchen.de\` for \`https://shop.münchen.de\`.

Expected: a domain entry written in unicode matches the same domain, exactly as the ASCII-compatible spelling of that entry already does. A different internationalised domain must still be blocked, and allowlist entries that aren't a plain hostname must never match anything.

Users who configure a regional or internationalised domain can't use that credential at all, and the error shows the same domain as both blocked and allowed.
`,
  leakTerms: [
    '43290',
    '43291',
    'de4c0528',
    'normalizeAllowedDomain',
    'punycode',
    'xn--',
    'domainToASCII',
  ],
  reference: 'de4c0528a8b87f47ae3cef9f3a3aee852aafdb31',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: 'de4c0528a8b87f47ae3cef9f3a3aee852aafdb31',
      files: [`${pkg}/test/credential-domain-restrictions.test.ts`],
      command: `cd ${pkg} && pnpm exec vitest run test/credential-domain-restrictions.test.ts`,
      report: 'exit-code',
    },
  },
});
