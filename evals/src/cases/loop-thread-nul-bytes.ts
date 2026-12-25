import {defineCase} from '../case.ts';

const test = 'packages/host/test/pg/pg-memory-and-fts.test.ts';

/** From a report in #project-n8n-loop (2026-12-16), fixed in 9b7a041a. */
export default defineCase({
  id: 'loop-thread-nul-bytes',
  title: "A thread that can't be opened after a tool printed NUL bytes",
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/werk', base: '603e08ef95488d0b5b406a776fee193174d90238'},
  source: 'internal Slack report',
  setup: ['pnpm install --frozen-lockfile'],
  prompt: `Something broke in a thread I was working on earlier this week, after a recent update I think. When I open it, instead of the conversation I get:

\`\`\`
invalid byte sequence for encoding "UTF8": 0x00
\`\`\`

I don't need that thread any more, but it looks like a bug: in that thread the agent had run a command whose output had NUL bytes in it.

Fix it so a thread like that is saved and opens again with its conversation exactly as it was, NUL bytes included, and so that searching threads still finds it by words from that output.
`,
  leakTerms: [
    '9b7a041a',
    '#33',
    'search_text',
    'extractMessageSearchText',
    'ls-files',
  ],
  reference: '9b7a041a73b861ece5f566068c985f8edb955b93',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: '9b7a041a73b861ece5f566068c985f8edb955b93',
      files: [test],
      command:
        'cd packages/host && node --import tsx --import ./raw-loader.mjs --test test/pg/pg-memory-and-fts.test.ts',
      report: 'exit-code',
    },
  },
});
