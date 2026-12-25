import {defineCase} from '../case.ts';

/** From n8n PR 46022. */
export default defineCase({
  id: 'n8n-mcp-pinned-data',
  title: 'Set and remove pinned data through the MCP server',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: 'f7679f92d39464d5d215ca4f5546ac3c05b1264b'},
  source: 'https://github.com/n8n-io/n8n/pull/46022',
  setup: [
    'pnpm install --frozen-lockfile --filter "n8n..."',
    'pnpm --filter "n8n^..." build',
  ],
  prompt: `An MCP client that edits workflows through n8n's MCP server (\`packages/cli/src/modules/mcp\`) can't save pinned data on a node, and can't see which nodes have any. Renaming a node also leaves its pinned data behind under the old name. Add support for pinned data to the tools.

**\`update_workflow\`** gets two operations:

- \`{type: "setNodePinData", nodeName, items}\` pins output items on a node. \`items\` needs at least one item. It replaces that node's pinned data and leaves other nodes' alone. It works on a node added earlier in the same batch. It fails for a node that doesn't exist, with the usual "node 'X' not found" error, and for a sticky note.
- \`{type: "removeNodePinData", nodeName}\` removes it. It also removes pinned data stored under a name no node has. If the node has none, or was removed earlier in the batch, nothing happens. If neither a node nor pinned data has that name, it fails.

Each item is stored as \`{json: {...}}\`. An item with an object under \`json\` keeps only its \`json\`; a flat object is wrapped in \`json\`. Unsafe keys such as \`__proto__\` are stripped.

\`renameNode\` moves pinned data to the new name and drops anything stale already stored there. \`removeNode\` deletes the node's pinned data.

In the code, \`toWorkflowSlice\` carries \`pinData\` through. A successful \`applyOperations\` returns the result in \`workflow.pinData\`, plus a boolean \`pinDataChanged\` that works like \`nodeGroupsChanged\`: true only when pinned data was set, removed or moved. The input is never mutated. The update includes \`pinData\` only when it changed, and sends \`{}\` once the last of it is gone.

**\`create_workflow_from_code\`** stores the pinned data from the code in the same item format.

**\`get_workflow_details\`** gets an input \`includePinData\`, false by default. When a workflow has pinned data, the returned \`workflow\` has \`pinnedItemCounts\`, the number of items by node name, and with \`includePinData\` also \`pinData\` itself. Both are absent when there is none. Older workflows can hold malformed values: skip a stored value that isn't a list, and skip items in a list that aren't objects. The result must still match the tool's output schema.
`,
  leakTerms: [
    '46022',
    '77d76a43',
    'CONTEXT-582',
    'toStoredPinData',
    'toReadablePinData',
  ],
  reference: '77d76a43495ccb16d5f51adf3da5c5bdbd68346b',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: '77d76a43495ccb16d5f51adf3da5c5bdbd68346b',
      files: [
        'packages/cli/src/modules/mcp/__tests__/create-workflow-from-code.tool.test.ts',
        'packages/cli/src/modules/mcp/__tests__/get-workflow-details.tool.test.ts',
        'packages/cli/src/modules/mcp/__tests__/update-workflow.tool.test.ts',
        'packages/cli/src/modules/mcp/__tests__/workflow-operations.test.ts',
      ],
      command: `cd packages/cli && N8N_LOG_LEVEL=silent DB_SQLITE_POOL_SIZE=4 DB_TYPE=sqlite pnpm exec vitest run src/modules/mcp/__tests__/workflow-operations.test.ts src/modules/mcp/__tests__/update-workflow.tool.test.ts src/modules/mcp/__tests__/get-workflow-details.tool.test.ts src/modules/mcp/__tests__/create-workflow-from-code.tool.test.ts --reporter=json --outputFile=/tmp/grade/report.json`,
      report: 'vitest-json',
      // They call a helper of the real change by name, which the prompt doesn't ask for.
      notGraded: [
        'applyOperations toStoredPinData wraps flat items in json and keeps wrapped items',
        'applyOperations toStoredPinData skips unsafe node names',
      ],
    },
  },
});
