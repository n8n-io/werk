import {defineCase} from '../case.ts';

const pkg = 'packages/@n8n/node-cli';

/** From n8n issue 34949, fixed in 95026305. */
export default defineCase({
  id: 'n8n-node-cli-dotted-scope',
  title: 'n8n node CLI rejects a dot in the package scope',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: 'e90283744a4f579dab5926dd6c4a9df729166dd4'},
  source: 'https://github.com/n8n-io/n8n/issues/34949',
  setup: [
    'pnpm install --frozen-lockfile --filter "@n8n/node-cli..."',
    'pnpm --filter "@n8n/node-cli^..." build',
  ],
  prompt: `Since my organization name on GitLab has a dot (\`.\`) in it, I can't create or build a node with the n8n node CLI.

To reproduce:

1. Run \`pnpm create @n8n/node@latest\`.
2. Name the new node package with a scope that has a dot in it, in my case \`@net.christianto/n8n-nodes-...\`.

It shows this error: "Must start with 'n8n-nodes-' or '@org/n8n-nodes-'. Examples: n8n-nodes-my-app, @mycompany/n8n-nodes-my-app".

Expected: it accepts a scope that contains dots, as npm does. A scope that starts or ends with a dot, or has two dots in a row, is still invalid, and the error message stays as it is.
`,
  leakTerms: ['34949', '34950', '95026305', 'regexScoped'],
  reference: '95026305a935f3bcb446a53925f4c85825ad082d',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: '95026305a935f3bcb446a53925f4c85825ad082d',
      files: [`${pkg}/src/utils/validation.test.ts`],
      command: `cd ${pkg} && pnpm exec vitest run src/utils/validation.test.ts`,
      report: 'exit-code',
    },
  },
});
