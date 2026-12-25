import {defineCase} from '../case.ts';

const test = 'packages/host/test/choose-model.test.ts';

/** From ce728d76, which had no report of its own: the prompt is written from its commit message. */
export default defineCase({
  id: 'loop-model-name-ties',
  title: 'A model name that several gateway routes share',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/werk', base: 'f3da348f6ba4eb886df3b5e723837500bbb1ec84'},
  source:
    'https://github.com/n8n-io/werk/commit/ce728d76401a3cf32497f4b6bf52d5e5eb942974',
  setup: ['pnpm install --frozen-lockfile'],
  prompt: `A Bifrost gateway can offer one model under several routes, for example \`anthropic/claude-opus-5-5\`, \`vertex/claude-opus-5-5\` and \`bedrock/claude-opus-5-5\`, and all of them get the same display name, "Claude Opus 5.5". When an agent starts a subagent and asks for "Claude Opus 5.5" by name, it fails with an error saying the name could be "Claude Opus 5.5, Claude Opus 5.5, Claude Opus 5.5". The agent can't tell them apart, so it can't ask again.

Fix how the host chooses the model for a subagent (\`chooseModel\`) so that when several enabled models share the exact name that was asked for:

- it takes the one the thread is already running on, if that is one of them;
- otherwise it takes the one the user has pinned as a favourite model, if exactly one of them is;
- otherwise it still fails, still ending with "Say which.", but the error now names each candidate by the full id it is enabled under (the \`id\` in the settings' models, such as \`bifrost/vertex/claude-opus-5-5\`), so the agent can ask again by id.

Asking for a model by its id must keep choosing exactly that model.
`,
  leakTerms: ['ce728d76', 'tie-breaker'],
  reference: 'ce728d76401a3cf32497f4b6bf52d5e5eb942974',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: 'ce728d76401a3cf32497f4b6bf52d5e5eb942974',
      files: [test],
      command:
        'cd packages/host && node --import tsx --import ./raw-loader.mjs --test test/choose-model.test.ts',
      report: 'exit-code',
    },
  },
});
