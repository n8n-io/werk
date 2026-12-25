import {defineCase} from '../case.ts';

/** From n8n PR 32977. */
export default defineCase({
  id: 'n8n-blocked-hostnames',
  title: 'Block outbound requests by hostname',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '37bc8230d8770b489b9cd213da35b6ba04737600'},
  source: 'https://github.com/n8n-io/n8n/pull/32977',
  // The whole workspace: n8n-workflow imports a type from a package it doesn't declare, so a filtered install can't build it.
  setup: [
    'pnpm install --frozen-lockfile',
    'pnpm --filter "n8n-core^..." build',
  ],
  prompt: `Our SSRF protection lets an operator allow destinations by hostname or IP range, but block them only by IP range. Operators also need to block a destination by name, even when it resolves to a public address. Add that.

- A new environment variable \`N8N_SSRF_BLOCKED_HOSTNAMES\` takes a comma-separated list and is empty by default. In \`SsrfProtectionConfig\` it is \`blockedHostnames\`.
- Entries match the way \`allowedHostnames\` entries do: case doesn't matter, and \`*.example.com\` matches every subdomain but not \`example.com\` itself.
- A trailing dot makes no difference, on the hostname or on the configured entry: \`internal.n8n.io.\` and \`internal.n8n.io\` are the same host. This applies to the allowed hostnames too.
- An allowed hostname wins over a blocked one, so an operator can block \`*.example.com\` and still allow \`api.example.com\`.
- The check applies everywhere the service checks a destination: before the request (\`validateUrl\`), at connect time (the lookup from \`createSecureLookup\`) and on redirects (\`validateRedirectSync\`). A blocked name is refused before any DNS lookup.
- The error is a new class \`SsrfBlockedHostnameError\` in \`packages/@n8n/backend-network/src/ssrf/ssrf-blocked-hostname.error.ts\`, next to \`SsrfBlockedIpError\`. Its message is "The request was blocked because the destination hostname is restricted".
- The existing \`ssrf.blocked\` event is emitted for these too, with reason \`blocked_hostname\` and the same phases as today.

IP-based rules must keep working as they do now.
`,
  leakTerms: ['32977', 'b4c4c168', 'CAT-3560', 'blockedHostnameMatcher'],
  reference: 'b4c4c168f725a6da2aa2108bf9cedf50d52e2346',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: 'b4c4c168f725a6da2aa2108bf9cedf50d52e2346',
      files: [
        'packages/@n8n/backend-network/src/ssrf/__tests__/hostname-matcher.test.ts',
        'packages/@n8n/backend-network/src/ssrf/__tests__/ssrf-protection.service.test.ts',
        'packages/@n8n/config/src/configs/__tests__/ssrf-protection.config.test.ts',
        'packages/@n8n/config/test/config.test.ts',
        'packages/core/src/execution-engine/node-execution-context/utils/__tests__/ssrf-integration.test.ts',
      ],
      command: `pnpm --filter @n8n/config build && (cd packages/@n8n/config && pnpm exec vitest run src/configs/__tests__/ssrf-protection.config.test.ts test/config.test.ts) && (cd packages/@n8n/backend-network && pnpm exec vitest run src/ssrf/__tests__/hostname-matcher.test.ts src/ssrf/__tests__/ssrf-protection.service.test.ts) && pnpm --filter @n8n/backend-network build && cd packages/core && pnpm exec vitest run src/execution-engine/node-execution-context/utils/__tests__/ssrf-integration.test.ts`,
      report: 'exit-code',
    },
  },
});
