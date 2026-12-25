import {defineCase} from '../case.ts';

/** From n8n PR 24822, which had no issue. */
export default defineCase({
  id: 'n8n-openrouter-provider-routing',
  title: 'Provider routing options in the OpenRouter Chat Model node',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: 'a91e012de6900afc0aadee56f2c4231095b78499'},
  source: 'https://github.com/n8n-io/n8n/pull/24822',
  setup: [
    'pnpm install --frozen-lockfile --filter "@n8n/n8n-nodes-langchain..."',
    'pnpm --filter "@n8n/n8n-nodes-langchain^..." build',
  ],
  prompt: `OpenRouter lets a request say which of its providers may handle it, but the OpenRouter Chat Model node (\`packages/@n8n/nodes-langchain/nodes/llms/LmChatOpenRouter\`) doesn't expose that. Add it.

Under Options, add a collection "Provider Routing" (\`providerRouting\`) with these fields. Each is sent to OpenRouter in the request body under \`provider\`, through the chat model's \`modelKwargs\`:

| Field | Type | Sent as |
| --- | --- | --- |
| \`order\` | comma-separated text | \`order\` (list) |
| \`allowFallbacks\` | boolean | \`allow_fallbacks\` |
| \`requireParameters\` | boolean | \`require_parameters\` |
| \`dataCollection\` | \`allow\` or \`deny\` | \`data_collection\` |
| \`zdr\` | boolean, zero data retention | \`zdr\` |
| \`only\` | comma-separated text | \`only\` (list) |
| \`ignore\` | comma-separated text | \`ignore\` (list) |
| \`sort\` | \`price\`, \`throughput\` or \`latency\` | \`sort\` |

- In the comma-separated fields, spaces around a name and empty entries are ignored.
- Only fields the user has set are sent. A boolean set to false counts as set.
- It works together with the existing Response Format option, which must still be sent.
- With neither provider routing nor a response format set, \`modelKwargs\` stays undefined, as it is today.
`,
  leakTerms: ['24822', 'd7dcba5c'],
  reference: 'd7dcba5c803578ee663ffd43f570ab1503fe407c',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: 'd7dcba5c803578ee663ffd43f570ab1503fe407c',
      files: [
        'packages/@n8n/nodes-langchain/nodes/llms/LmChatOpenRouter/test/LmChatOpenRouter.test.ts',
      ],
      command: `cd packages/@n8n/nodes-langchain && pnpm exec vitest run nodes/llms/LmChatOpenRouter/test/LmChatOpenRouter.test.ts`,
      report: 'exit-code',
    },
  },
});
