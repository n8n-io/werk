import {defineCase} from '../case.ts';

/** From a community feature request, added in n8n PR 24151. */
export default defineCase({
  id: 'n8n-http-webdav-methods',
  title: 'WebDAV methods in the HTTP Request node',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: '0a286c0530b3498a591dc0a80cae7a8398c02667'},
  source:
    'https://community.n8n.io/t/add-support-in-the-http-request-node-for-the-propfind-http-method/27697',
  setup: [
    'pnpm install --frozen-lockfile --filter "n8n-nodes-base..."',
    'pnpm --filter "n8n-nodes-base^..." build',
  ],
  prompt: `I use n8n with a WebDAV server and can't make the requests it needs from the HTTP Request node. \`PROPFIND\` isn't in the Method list, and when I set the method with an expression, the node doesn't convert the request body for it, because it only does that for \`PATCH\`, \`POST\`, \`PUT\` and \`GET\`.

Please add \`PROPFIND\`, \`MKCOL\`, \`MOVE\`, \`COPY\` and \`REPORT\` to version 3 of the HTTP Request node (\`packages/nodes-base/nodes/HttpRequest/V3\`):

- Most people don't need them, so they stay out of the Method list until a new boolean under Options is on: "Enable WebDAV Methods" (\`webdavMethods\`), off by default.
- If a node already has one of these methods selected and the option is off, that one method stays visible in the list so the saved choice isn't lost. The other four stay hidden.
- No method ever shows twice in the list. That includes when the option is on and a WebDAV method is selected, and when Method is an expression.
- Method stays a normal options list; use display conditions on its entries.
- Body content types such as form data are converted for the WebDAV methods as they are for \`POST\`. \`GET\` keeps working as it does now, and \`HEAD\` bodies are still not converted.
`,
  leakTerms: [
    '24151',
    '6f5269ac',
    '27697',
    'webdavMethodOptions',
    'methodsWithoutBody',
  ],
  reference: '6f5269acff8e9a7c941a0d34193f15d9b5e25fb7',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: '6f5269acff8e9a7c941a0d34193f15d9b5e25fb7',
      files: [
        'packages/nodes-base/nodes/HttpRequest/test/node/HttpRequestV3.test.ts',
      ],
      command: `cd packages/nodes-base && pnpm exec vitest run nodes/HttpRequest/test/node/HttpRequestV3.test.ts`,
      report: 'exit-code',
    },
  },
});
