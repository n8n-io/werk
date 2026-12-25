import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

import {CASES, caseById} from './cases/index.ts';
import {MODELS, modelByKey} from './models.ts';
import {type Agent, runEvals} from './run.ts';
import {watch} from './watch.ts';

const USAGE = `Usage: pnpm evals <command> [options]

Commands:
  list                    The cases and models. --ids prints just the case ids, as JSON.
  run                     Run cases and grade them.
  watch                   Serve a live view of runs at http://127.0.0.1:4317 (--port to change).

Options for run:
  --case <id>             A case to run (repeatable). All cases when absent.
  --model <key>           A model to run them on (repeatable). All of them when absent.
  --agent <loop|oracle|nop>
                          loop runs the CLI (default). oracle applies the real change and nop changes nothing,
                          to check a case: the oracle must pass and nop must fail. Neither calls a model.
  --repeats <n>           Attempts per case and model (default 1).
  --budget <usd>          Spend cap per model (default 16).
  --concurrency <n>       Attempts at once (default 1).
  --label <name>          Output folder under .local/evals/ (default: the date and time).
  --cli <path>            The CLI tarball (default: the newest in apps/cli/out).

Exits with 1 when an attempt errored, an oracle attempt failed or a nop attempt passed. A model failing a case is
a result, not an error.

Needs Docker. The loop agent also needs BIFROST_API_KEY, in the environment or evals/.env.local.`;

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    case: {type: 'string', multiple: true},
    model: {type: 'string', multiple: true},
    agent: {type: 'string', default: 'loop'},
    repeats: {type: 'string', default: '1'},
    budget: {type: 'string', default: '16'},
    port: {type: 'string', default: '4317'},
    concurrency: {type: 'string', default: '1'},
    label: {type: 'string'},
    cli: {type: 'string'},
    ids: {type: 'boolean'},
    help: {type: 'boolean', short: 'h'},
  },
});

const command = positionals[0];

if (values.help || !command) {
  console.log(USAGE);
} else if (command === 'list' && values.ids) {
  console.log(JSON.stringify(CASES.map(c => c.id)));
} else if (command === 'list') {
  for (const c of CASES)
    console.log(
      `${c.id.padEnd(28)} ${c.repo.name}@${c.repo.base.slice(0, 10)}  ${c.title}`,
    );
  console.log();
  for (const m of MODELS)
    console.log(
      `${m.key.padEnd(28)} bifrost/${m.route}${m.effort ? ` (${m.effort})` : ''}`,
    );
} else if (command === 'watch') {
  const url = await watch(
    join(fileURLToPath(new URL('../..', import.meta.url)), '.local', 'evals'),
    Number(values.port),
  );

  console.log(`Watching eval runs at ${url}`);
} else if (command === 'run') {
  const agent = values.agent as Agent;
  if (!['loop', 'oracle', 'nop'].includes(agent))
    throw new Error(`Unknown agent "${agent}".`);
  const label =
    values.label ??
    new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') +
      (agent === 'loop' ? '' : `-${agent}`);

  const {dir, summary} = await runEvals({
    cases: values.case?.map(caseById) ?? CASES,
    models: values.model?.map(modelByKey) ?? MODELS,
    agent,
    repeats: Number(values.repeats),
    budgetUsd: Number(values.budget),
    concurrency: Number(values.concurrency),
    label,
    ...(values.cli && {cliTarball: values.cli}),
    log: line => console.log(line),
  });

  const t = summary.totals;
  console.log(
    `\n${t.passed}/${t.attempts} passed, ${t.errors} errors, ${t.skipped} skipped, $${t.costUsd.toFixed(2)}. Results in ${dir}`,
  );

  if (
    t.errors > 0 ||
    (agent === 'oracle' && t.passed < t.attempts) ||
    (agent === 'nop' && t.passed > 0)
  )
    process.exitCode = 1;
} else {
  console.error(USAGE);
  process.exitCode = 2;
}
