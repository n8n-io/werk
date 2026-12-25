import {defineCase} from '../case.ts';

const pkg = 'packages';

/** From n8n issue 40486, fixed in b09efb70. */
export default defineCase({
  id: 'n8n-expression-multiple-escapes',
  title: 'Expressions with more than one escaped closing bracket',
  kind: 'bug-fix',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/n8n', base: 'f090f534802f004ecc8738f67b4561167a4891bd'},
  source: 'https://github.com/n8n-io/n8n/issues/40486',
  setup: [
    'pnpm install --frozen-lockfile --filter "@n8n/tournament..." --filter "n8n-workflow..."',
    'pnpm --filter "@n8n/tournament^..." --filter "n8n-workflow^..." build',
  ],
  prompt: `Escaping a closing bracket inside an expression works once but not twice. With two or more \`\\}}\` in the same expression, evaluation fails with a syntax error.

To reproduce, evaluate these expressions:

\`\`\`
{{ [{ a: { b: 1 \\}}][0].a.b }}                     -> 1 (works)
{{ [{ a: { b: 1 \\}}, { a: { b: 2 \\}}][1].a.b }}    -> invalid syntax
\`\`\`

Expected: the second expression returns \`2\`, the same way a single escape works.

The expression splitter is in \`packages/@n8n/tournament\`, and \`packages/workflow\` has its own copy of it; both have the problem. Splitting an expression and joining it back must give the original text, whatever the number of escaped brackets.
`,
  leakTerms: ['40486', '40487', 'b09efb70', 'replaceAll'],
  reference: 'b09efb706cc9f8b7f4d4328e5bfe13fee9e145eb',
  timeLimitSec: 20 * 60,
  maxSteps: 150,
  grade: {
    tests: {
      commit: 'b09efb706cc9f8b7f4d4328e5bfe13fee9e145eb',
      files: [
        `${pkg}/@n8n/tournament/test/Expression.test.ts`,
        `${pkg}/@n8n/tournament/test/ExpressionSplitter.test.ts`,
        `${pkg}/workflow/test/ExpressionExtensions/expression-extension.test.ts`,
      ],
      command: `cd ${pkg}/@n8n/tournament && pnpm exec vitest run test/Expression.test.ts test/ExpressionSplitter.test.ts && cd ../../workflow && pnpm exec vitest run test/ExpressionExtensions/expression-extension.test.ts`,
      report: 'exit-code',
    },
  },
});
