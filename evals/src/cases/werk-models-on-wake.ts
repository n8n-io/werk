import {defineCase} from '../case.ts';

/** From werk PR 184, which had no issue. */
export default defineCase({
  id: 'werk-models-on-wake',
  title: 'Find new models when coming back to the app',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/werk', base: '12ef5659c13604250d8e92b4268efb7fa64173e3'},
  source: 'https://github.com/n8n-io/werk/pull/184',
  setup: ['pnpm install --frozen-lockfile'],
  prompt: `New models take too long to show up in the app. The host refreshes its model catalog every 6 hours, but that timer stands still while the computer sleeps, so a laptop that is closed every night can go days without a refresh. And models that come with a Claude or ChatGPT subscription have a list of their own, which a new catalog doesn't update.

For a host created with \`loadCatalog: 'background'\` (see \`packages/host/src/create-host.ts\`):

- Coming back to the app looks for new models when the catalog was last downloaded longer ago than the refresh interval. There are two ways back: the window gets focus (\`windowFocus(true)\` on \`AppContext\`, which exists), and the computer wakes up. For waking, add a public \`resume()\` to \`AppContext\`. It also resumes follows, which the desktop app and server do directly today; have them call it instead.
- After an attempt that failed, for example offline, coming back doesn't try again for 5 minutes. After that it does, without waiting for the full interval.
- When a new catalog has been downloaded, connected Claude and ChatGPT subscriptions look up their models again.
- They also do so once at launch, even when the cached catalog is still fresh. That must not download the catalog again.
- Ephemeral hosts don't look up subscription models by themselves.

Looking up a ChatGPT subscription's models can renew its sign-in token, because it expired or was rejected. The models found must be saved in that case too; today they are lost.
`,
  leakTerms: [
    '#184',
    'pull/184',
    'da202eee',
    'refreshModelsIfDue',
    'catalogDownloadedAt',
    'CATALOG_RETRY_MS',
    'refreshSubscriptions',
    'runCatalogRefresh',
  ],
  reference: 'da202eee16b3ddc62bc84fc141cd9ba6ad9ed908',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: 'da202eee16b3ddc62bc84fc141cd9ba6ad9ed908',
      files: [
        'packages/host/test/create-host.test.ts',
        'packages/host/test/settings-handlers.test.ts',
      ],
      command: `cd packages/host && node --import tsx --import ./raw-loader.mjs --test test/create-host.test.ts test/settings-handlers.test.ts`,
      report: 'exit-code',
    },
  },
});
