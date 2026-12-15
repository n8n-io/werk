import {appendFileSync, mkdirSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {Session} from '../src/control/loop/session.ts';
import {snapshotCatalog} from '../src/intelligence/models/catalog.ts';
import {configFromCatalog} from '../src/intelligence/models/model-config.ts';
import {resolveModel} from '../src/intelligence/models/resolve-model.ts';
import {minimalReasoning} from '../src/intelligence/models/thread-title.ts';
import {withUsage} from '../src/intelligence/models/usage/meter.ts';
import {priceCall} from '../src/intelligence/models/usage/price.ts';
import {tempSandbox} from '../test/helpers.ts';
import {report} from './failure-recovery/report.ts';
import {
  fixture,
  grade,
  scenarios,
  type Scenario,
  type Arm,
} from './failure-recovery/scenarios.ts';

const offline = process.argv[2] === '--report';
const [mode, folder, ...models] = process.argv.slice(offline ? 3 : 2);
const plain = mode === '--plain';
if (
  (mode !== '--live' && !plain) ||
  !folder ||
  !models.length ||
  new Set(models).size !== models.length
)
  throw new Error(
    'Usage: node --import tsx scripts/failure-recovery.ts [--report] --live|--plain DIR MODEL_ID ...',
  );

const catalog = snapshotCatalog();

function engine(id: string) {
  const [provider, ...parts] = id.split('/');
  const model = parts.join('/');
  const config = provider && configFromCatalog(catalog, provider, model);
  const price =
    provider && catalog[provider]?.models.find(m => m.id === model)?.cost;

  if (!config || !price) throw new Error('Missing model or price for ' + id);

  return {id, price, resolved: resolveModel(minimalReasoning(config))};
}

async function trial(e: ReturnType<typeof engine>, s: Scenario, arm: Arm) {
  const {dir, sandbox} = tempSandbox();
  const {question, namespace, trace} = fixture(s, arm, plain);
  const calls: {input: number; output: number; cache: number; cost: number}[] =
    [];

  const tools: string[] = [];
  const steps = s.group === 'short' ? 3 : 10;
  const session = new Session({
    ...e.resolved,
    modelId: e.id,
    sandbox,
    tools: {},
    policy: 'auto',
    maxSteps: steps,
    loadTools: async () => ({
      tools: {},
      deferred: [namespace],
      sections:
        arm === 'prompt'
          ? [
              {
                slot: 'mcp',
                title: 'Temporary read failures',
                body: 'For a temporary service error, timeout or rate limit on a read-only tool, retry the failed read up to twice. Do not retry successful reads, writes, access denials or missing records.',
              },
            ]
          : [],
    }),
    watchWorkspace: false,
    memory: false,
    onEvent: event => {
      if (event.type === 'tool.started' && event.input !== undefined)
        tools.push(event.tool);
    },
  });

  try {
    const outcome = await withUsage(
      {
        observer: ({usage}) => {
          if (!usage) return;
          const price = priceCall(usage, e.price);
          if (price)
            calls.push({
              input: usage.input,
              output: usage.output,
              cache: usage.cacheRead,
              cost: price.total,
            });
        },
      },
      () => session.run(question, AbortSignal.timeout(90_000)),
    );

    const record = trace();
    const score = grade(
      s,
      record,
      outcome.text,
      outcome.status === 'completed',
    );

    const cost = calls.reduce((sum, c) => sum + c.cost, 0);

    return {
      model: e.id,
      id: s.id,
      group: s.group,
      arm,
      steps,
      status: outcome.status,
      text: outcome.text,
      tools,
      record,
      score,
      ms: outcome.durationMs,
      calls,
      cost,
    };
  } finally {
    session.dispose();
    rmSync(dir, {recursive: true, force: true});
  }
}

export type Trial = Awaited<ReturnType<typeof trial>>;

const arms: Arm[] = plain
  ? ['baseline', 'prompt', 'recovery']
  : ['baseline', 'recovery'];

if (offline) {
  console.log(JSON.stringify(report(folder, models, arms), null, 2));
} else {
  const engines = models.map(engine);
  mkdirSync(folder, {recursive: false});
  await Promise.all(
    engines.map(async (e, idx) => {
      const log = join(folder, encodeURIComponent(e.id) + '.jsonl');
      writeFileSync(log, '', {flag: 'wx', mode: 0o600});

      for (const [i, s] of scenarios.entries()) {
        if (plain && s.group !== 'read') continue;
        const order = plain && (i + idx) % 2 ? arms.toReversed() : arms;
        const start = (i + idx) % order.length;

        for (const arm of [...order.slice(start), ...order.slice(0, start)]) {
          const row = await trial(e, s, arm);
          appendFileSync(log, JSON.stringify(row) + '\n');
          console.log(
            e.id,
            s.id,
            arm,
            row.status,
            row.score.pass ? 'pass' : 'miss',
            row.calls.length,
            row.cost.toFixed(5),
          );
        }
      }
    }),
  );
}
