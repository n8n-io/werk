import {defineCase} from '../case.ts';

const pkg = 'packages/@n8n/nodes-langchain';

/** From n8n issue 45323, fixed in 5c073313. */
export default defineCase({
  id: 'n8n-mcp-nullable-params',
  title: 'MCP Client node treats nullable parameters as strings',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '845e18e453d89f70355259c51cf767e24e119c9c'},
  source: 'https://github.com/n8n-io/n8n/issues/45323',
  setup: [
    'pnpm install --frozen-lockfile --filter "@n8n/n8n-nodes-langchain..."',
    'pnpm --filter "@n8n/n8n-nodes-langchain^..." build',
    // The package's Vitest config loads this built package, which isn't among its build dependencies.
    'pnpm --filter @n8n/vitest-config build:test-tooling',
  ],
  prompt: `I'm running into an issue with nullable tool parameters in the MCP Client node.

Under "Values to Send", an optional integer shows up as a number field, which is correct. But if I make that same parameter nullable, n8n shows a text field instead. The same happens with booleans, enums and arrays. Nullable enums don't get a dropdown either.

The problem is that entering \`5\` sends \`"5"\` to the MCP server. The server expects a number and rejects the request.

These are the three schema formats involved:

\`\`\`json
"limit":   {"anyOf": [{"type": "integer"}, {"type": "null"}]}
"score":   {"oneOf": [{"type": "null"}, {"type": "number"}]}
"verbose": {"type": ["boolean", "null"]}
\`\`\`

This can affect servers using Python's \`Optional[int]\`, Zod's \`.nullable()\`, or nullable types in Go and Rust.

I think the issue is in \`jsonSchemaTypeToFieldType\` in \`packages/@n8n/nodes-langchain/nodes/mcp/McpClient/utils.ts\`. It doesn't handle \`anyOf\`, \`oneOf\` or arrays in \`type\`, so the original field type gets lost.

To reproduce: register a tool whose input schema has \`limit: z.number().int().nullable().optional()\`, connect it to an MCP Client node, set \`limit\` to \`5\` and execute. The node fails with:

\`\`\`
MCP error -32602: Input validation error: Invalid arguments for tool search_notes: Expected number, received string at limit
\`\`\`

Expected: making a parameter nullable shouldn't change its field. Integers keep number fields, booleans toggles, enums their dropdown options, arrays their example default; the parameter's own title stays its label. A parameter that allows several real types (say string or number) is still a text field.
`,
  leakTerms: ['45323', '45334', '5c073313', 'withoutNull', 'isNullSchema'],
  reference: '5c07331388953a7dcd361af23a5ad3ec2427475f',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: '5c07331388953a7dcd361af23a5ad3ec2427475f',
      files: [`${pkg}/nodes/mcp/McpClient/__test__/utils.test.ts`],
      command: `cd ${pkg} && pnpm exec vitest run nodes/mcp/McpClient/__test__/utils.test.ts`,
      report: 'exit-code',
    },
  },
});
