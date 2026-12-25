import {defineCase} from '../case.ts';

/** From werk commit a9f42682, which had no issue. */
export default defineCase({
  id: 'werk-script-background-jobs',
  title: 'Long shell commands in a script carry on as background jobs',
  kind: 'feature',
  stance: 'regression',
  tiers: ['nightly'],
  repo: {name: 'n8n-io/werk', base: 'ba0d89596285f6899e014cbfc1c083541977b436'},
  source:
    'https://github.com/n8n-io/werk/commit/a9f42682433274d60a0ccd146ac53d01f5bbdde9',
  setup: ['pnpm install --frozen-lockfile'],
  prompt: `In the agent's \`run_script\` tool, \`sh()\` kills a command when it reaches its timeout. A build or a long test run is lost that way, and the agent has to start it again. Let the command carry on as a background job instead, so the script can follow it. The tool is in \`packages/core/src/control/capabilities/tools/run-script.ts\`.

- When a command is still running at its \`timeoutMs\`, \`sh()\` resolves with \`{ok: false, exitCode: null, output, running: true, job}\`. \`output\` is what the command has printed so far, and \`job\` is its id in the thread's existing job table (\`job_...\`).
- The script itself has a time limit too (\`timeout_ms\`). A command that is still running about 3 seconds before that limit moves to the background in the same way, so the script has time to return.
- \`bg.wait(job, ms)\` waits for such a job and returns \`{status, exitCode, output}\`, with the output since the last read. The status of a finished command is \`exited\`. \`bg.status\`, \`bg.stop\` and \`bg.list\` cover these jobs as well as the background scripts they handle now.
- The job is marked as a background job in the table, and keeps running after the script has returned. Only commands that moved to the background count towards the limit on background jobs; a script can still run many short commands in parallel.
- When the script is stopped by the user or fails, commands it is still waiting for are stopped, as they are today.

Tell the agent about this in the tool's description.
`,
  leakTerms: [
    'a9f42682',
    'DEADLINE_MARGIN_MS',
    'runCommandInScript',
    'shCtx',
    'jobFor',
    'jobView',
    'waitJob',
    'settleStopped',
  ],
  reference: 'a9f42682433274d60a0ccd146ac53d01f5bbdde9',
  timeLimitSec: 30 * 60,
  maxSteps: 200,
  grade: {
    tests: {
      commit: 'a9f42682433274d60a0ccd146ac53d01f5bbdde9',
      files: ['packages/core/test/tools/run-script.test.ts'],
      // The skipped test needs ripgrep, which the image doesn't have.
      command: `cd packages/core && node --import tsx --test --test-skip-pattern='returns raw text from fs.read' test/tools/run-script.test.ts`,
      report: 'exit-code',
    },
  },
});
