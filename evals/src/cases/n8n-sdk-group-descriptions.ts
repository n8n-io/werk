import {defineCase} from '../case.ts';

/** From n8n PR 35254. */
export default defineCase({
  id: 'n8n-sdk-group-descriptions',
  title: 'Descriptions on node groups in the workflow SDK',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '6f44922d004da915342155ff621a1b9b3c315f70'},
  source: 'https://github.com/n8n-io/n8n/pull/35254',
  setup: [
    'pnpm install --frozen-lockfile --filter "@n8n/workflow-sdk..."',
    'pnpm --filter "@n8n/workflow-sdk^..." build',
  ],
  prompt: `Node groups on the canvas can have a description, shown when the group is collapsed, but the workflow SDK (\`packages/@n8n/workflow-sdk\`) drops it at every step. An agent that writes workflows with the SDK can't add a description, and loses the ones already there when it edits a workflow. Support them:

- \`.group(name, members, options?)\` takes an optional third argument, \`{ description }\`, both on the builder and in workflow code that the SDK parses.
- \`toJSON()\` writes it as \`description\` on the entry in \`nodeGroups\`. The key is left out when there is no description, when it is blank, and when imported JSON holds something other than a string. Text longer than n8n's own limit (\`GROUP_DESCRIPTION_MAX_LENGTH\` in \`n8n-workflow\`) is cut to it.
- A workflow loaded with \`workflow.fromJSON\` keeps its group descriptions, also after it is edited.
- \`generateWorkflowCode\` writes the description so the code parses back to the same thing, in this form: \`.group('Ingestion', [fetch_data, transform], { description: 'Pulls the CRM contacts' })\`. Quotes in the text are escaped as elsewhere in the generated code. A group without a description keeps the two-argument form.

Update the SDK's own reference text for agents too, so they know the option exists.
`,
  leakTerms: [
    '35254',
    '68e4c528',
    'ADO-5627',
    'AuthoredNodeGroup',
    'ResolvedNodeGroup',
    'normalizeGroupDescription',
  ],
  reference: '68e4c528b923ba5d96642a3d998cabdd08d4ab0c',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: '68e4c528b923ba5d96642a3d998cabdd08d4ab0c',
      files: [
        'packages/@n8n/workflow-sdk/src/node-groups.test.ts',
        'packages/@n8n/workflow-sdk/src/ast-interpreter/interpreter.test.ts',
      ],
      command: `cd packages/@n8n/workflow-sdk && pnpm exec vitest run src/node-groups.test.ts src/ast-interpreter/interpreter.test.ts`,
      report: 'exit-code',
    },
  },
});
