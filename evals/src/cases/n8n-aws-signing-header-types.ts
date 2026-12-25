import {defineCase} from '../case.ts';

const pkg = 'packages/nodes-base';

/** From n8n issue 34321, fixed in d6f26cfe. */
export default defineCase({
  id: 'n8n-aws-signing-header-types',
  title: 'AWS-signed upload fails on a numeric Content-Length',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: 'ccb204ab9f02101b65f3bb7432ee774463cac79b'},
  source: 'https://github.com/n8n-io/n8n/issues/34321',
  setup: [
    'pnpm install --frozen-lockfile --filter "n8n-nodes-base..."',
    'pnpm --filter "n8n-nodes-base^..." build',
  ],
  prompt: `Any request that is signed with an AWS credential **and** sends a binary file stored on disk (\`binaryDataMode: filesystem\`) fails immediately with:

\`\`\`
headers[headerName].trim is not a function
\`\`\`

It is not node-specific: every node that signs an AWS request with a binary body is affected. Confirmed on the AWS S3 node (Upload) and on the HTTP Request node (PUT to S3, Authentication = Predefined Credential Type → AWS). Reading from S3 is unaffected.

A non-string header value appears to reach header normalisation, which calls \`.trim()\`. As it only reproduces with filesystem binary mode, the likely culprit is a numeric \`Content-Length\` (from the on-disk file size), for example on S3 multipart part uploads.

To reproduce:

1. Set \`N8N_DEFAULT_BINARY_DATA_MODE=filesystem\`.
2. Fetch a file into a binary property.
3. Upload it to S3 with the AWS S3 node or the HTTP Request node with an AWS credential.
4. Execute: the error is thrown before the request is sent.

Expected: the file uploads and the request is signed correctly, with \`Content-Length\` among the signed headers. Header values that aren't strings should be handled too: numbers become strings, arrays become one value joined by commas without spaces (\`a,b\`), and headers whose value is null or undefined are left out.
`,
  leakTerms: ['34321', '34534', 'd6f26cfe'],
  reference: 'd6f26cfe7dec41f9f823abdb737301849e5d3d9d',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: 'd6f26cfe7dec41f9f823abdb737301849e5d3d9d',
      files: [`${pkg}/credentials/test/Aws.signing.test.ts`],
      command: `cd ${pkg} && pnpm exec vitest run credentials/test/Aws.signing.test.ts`,
      report: 'exit-code',
    },
  },
});
