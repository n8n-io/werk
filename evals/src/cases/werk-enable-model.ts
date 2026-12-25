import {defineCase} from '../case.ts';

/** From werk commit 3a91f042, which had no issue. */
export default defineCase({
  id: 'werk-enable-model',
  title: 'More models for subagents in a headless run',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/werk', base: 'd395fe70f9d199d5fa3e17e3fb89d767ea5fa374'},
  source:
    'https://github.com/n8n-io/werk/commit/3a91f0423e5300956bd12f615b7160b0fba507e3',
  setup: ['pnpm install --frozen-lockfile'],
  prompt: `In a headless run (\`loop --ephemeral -p ...\`), only the model given with \`--model\` is available, so the agent can't start a subagent on a different one. Add a CLI flag for that, \`--enable-model <provider/model>\`, which can be given more than once.

Rules for the flag:

- It only works with \`--ephemeral\`.
- It needs a main model, from \`--model\` or \`LOOP_MODEL\`, in \`provider/model\` form. If that is missing, the error names \`--model\`.
- Its value has the same form. The model part may contain more slashes (\`bifrost/openai/gpt-5\`), but no empty parts and no spaces. An invalid value gives an error that names \`--enable-model\`.
- With \`--base-url\`, every model must have the same provider as the main one, so that no other provider's key goes to that address. Otherwise the error says they need the "same provider".

What it does:

- The parsed options have the values as \`enableModels\`, a list of strings, and \`modelForRun\` in \`apps/cli/src/host/run-model.ts\` takes an option with the same name.
- The main model is registered first, then each other model once; repeats, and the main model listed again, are ignored. With \`--base-url\` they all share the one connection.
- A model may already be saved in settings, where a custom model has an id of its own. \`custom/<model>\` then means the saved custom model whose \`modelId\` is \`<model>\`. A saved model counts as registered: use it, don't add it again. This goes for the main model too.
- The main model stays the thread's model. Subagents still use it unless the agent asks for another by name or id, so the setting for the default subagent model stays unset.
- If a model can't be registered, or there are no credentials for it, the run ends before any model is called: exit code 2, and with \`--output json\` a result with status \`invalid-config\`, a null \`sessionId\` and an error that contains \`--enable-model <model>\`.

Document the flag in the help text and in \`docs/cli-ci-contract.md\`.
`,
  leakTerms: ['3a91f042', 'registerModel'],
  reference: '3a91f0423e5300956bd12f615b7160b0fba507e3',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: '3a91f0423e5300956bd12f615b7160b0fba507e3',
      files: ['apps/cli/test/args.test.ts', 'apps/cli/test/host-cli.test.ts'],
      command: `cd apps/cli && node --import tsx --import @n8n-loop/host/raw-loader --test test/args.test.ts test/host-cli.test.ts`,
      report: 'exit-code',
    },
  },
});
