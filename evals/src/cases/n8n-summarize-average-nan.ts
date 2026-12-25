import {defineCase} from '../case.ts';

const pkg = 'packages/nodes-base';

/** From n8n issue 41542, fixed in be2da292. */
export default defineCase({
  id: 'n8n-summarize-average-nan',
  title: 'Summarize node: Average returns NaN for a group with no numbers',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '94b95bf46152547a9b3db5d4e36f0e45b3173dab'},
  source: 'https://github.com/n8n-io/n8n/issues/41542',
  setup: [
    'pnpm install --frozen-lockfile --filter "n8n-nodes-base..."',
    'pnpm --filter "n8n-nodes-base^..." build',
  ],
  prompt: `The Summarize node's **Average** aggregation returns \`NaN\` for a group that has no numeric values (every value of the field is a string such as \`'n/a'\`, an empty string, or missing).

\`NaN\` is not valid JSON, so it is saved and shown as \`null\`, but the next node in the same execution still receives \`NaN\`: \`{{ $json.average_Qty }}\` is \`NaN\`, an IF "is empty" check does not match it, and any arithmetic downstream turns into \`NaN\` too. **Min** and **Max** already return \`null\` in exactly this case, so Average is the only one that leaks \`NaN\`.

To reproduce:

1. Feed a Summarize node the items \`{Sku: 'A', Qty: 2}\`, \`{Sku: 'A', Qty: 4}\`, \`{Sku: 'B', Qty: 'n/a'}\`, \`{Sku: 'B', Qty: ''}\`.
2. Choose **Average** of \`Qty\` and split by \`Sku\`.
3. Reference \`{{ $json.average_Qty }}\` for group B in the next node.

Expected: \`null\` for group B, the same as Min and Max. Group A's average is unchanged, and **Sum** still gives \`0\` for group B.
`,
  leakTerms: ['41542', '41430', 'be2da292'],
  reference: 'be2da292fa3b767e4b2bfd94f65f96d522a4e989',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: 'be2da292fa3b767e4b2bfd94f65f96d522a4e989',
      files: [
        `${pkg}/nodes/Transform/Summarize/test/unitTests/splitData.test.ts`,
      ],
      command: `cd ${pkg} && pnpm exec vitest run nodes/Transform/Summarize/test/unitTests/splitData.test.ts`,
      report: 'exit-code',
    },
  },
});
