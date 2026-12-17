// pnpm bench:cli [trials] [micro|cold] — see docs/cli-ci-contract.md.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import {createFakeModel} from '../.agents/skills/verify-loop/fake-model/server.mjs';
import {readThreadBundle} from '../packages/host/src/thread-bundle/import.ts';

const binary =
  process.env.LOOP_BENCH_BIN ??
  fileURLToPath(new URL('../apps/cli/dist/loop.mjs', import.meta.url));

const repo = fileURLToPath(new URL('../', import.meta.url));
const lines = Array.from({length: 10}, (_, i) => `fixture line ${i + 1}`);
const reads = lines.map((_, i) => ({
  tools: [
    {
      name: 'run_script',
      args: {
        title: `read line ${i + 1}`,
        code: `return await fs.read('input.txt', {offset: ${i + 1}, limit: 1});`,
      },
    },
  ],
}));

const reviewSteps = [
  {tools: [{name: 'load_skill', args: {name: 'triage'}}]},
  {
    expect: 'Read the logs.',
    tools: [
      {
        name: 'call_tool',
        args: {namespace: 'fixture', tool: 'lookup', arguments: {}},
      },
    ],
  },
  {
    expect: 'update-confirmed',
    tools: [
      {
        name: 'run_script',
        args: {
          title: 'read package.json and search cli.result',
          code: "return await Promise.all([fs.read('apps/cli/package.json'), fs.search('cli.result', 'apps/cli/src')]);",
        },
      },
    ],
  },
];

const prompt = 'Reply with Done. and nothing else.';
const answer = 'Done.';
// A reproducible unavailable catalog, not a simulation of actual internet latency.
const delay = Number(process.env.CATALOG_MS ?? 200);
assert.ok(Number.isFinite(delay) && delay >= 0);
const offline = `data:text/javascript,${encodeURIComponent(`
  const local = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input.url ?? input);
    if (url.href === 'https://models.dev/api.json') {
      console.error('catalog lookup');
      await new Promise(resolve => setTimeout(resolve, ${delay}));
      return new Response(null, {status: 503});
    }
    if (url.origin !== process.env.MOCK_URL) {
      console.error('blocked fetch:', url.origin);
      throw new Error('offline');
    }
    return local(input, init);
  };
`)}`;

async function trial({
  bin,
  suite,
  persistent,
  mcp,
  skills,
  preflight,
  review,
  steps = [],
}) {
  const root = mkdtempSync(join(tmpdir(), 'loop-bench-'));
  const cwd = suite === 'cold' ? checkout : join(root, 'work');
  const session = join(root, 'run.loopthread');
  const usage = join(root, 'usage.jsonl');
  const server = createFakeModel();

  try {
    if (suite === 'micro') {
      mkdirSync(cwd);
      writeFileSync(join(cwd, 'input.txt'), lines.join('\n'));
    }

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const turns = [...steps, {say: answer}];
    const seeded = await fetch(`${url}/__fake/script`, {
      method: 'POST',
      body: JSON.stringify({
        script: {turns},
      }),
    });

    assert.ok(seeded.ok, await seeded.text());
    const arrivals = [];
    const finishes = [];
    let first, result;
    server.on('request', (req, res) => {
      if (!req.url.endsWith('/chat/completions')) return;
      arrivals.push(performance.now());
      res.once('finish', () => finishes.push(performance.now()));
    });

    const config = join(root, 'mcp.json');

    if (mcp) {
      writeFileSync(
        config,
        JSON.stringify({
          mcpServers: {
            fixture: {
              command: process.execPath,
              args: [
                fileURLToPath(
                  new URL(
                    '../apps/cli/test/ephemeral-stdio.mjs',
                    import.meta.url,
                  ),
                ),
                join(root, 'mcp.log'),
              ],
              required: true,
              timeoutMs: 3000,
              tools: {lookup: {access: 'read', required: true}},
            },
          },
        }),
      );
    }

    const bundle = join(root, 'skills');

    if (skills) {
      mkdirSync(join(bundle, 'triage'), {recursive: true});
      writeFileSync(
        join(bundle, 'triage', 'SKILL.md'),
        '---\nname: triage\ndescription: Investigate incidents\n---\nRead the logs.',
      );
    }

    const start = performance.now();
    const child = spawn(
      process.execPath,
      [
        '--import',
        offline,
        bin,
        ...(persistent
          ? ['--local', '--one-shot', '--data-dir', join(root, 'data')]
          : ['--ephemeral']),
        ...(review ? ['--review-profile'] : []),
        ...(mcp ? ['--mcp-config', config] : []),
        ...(skills
          ? [
              '--skills-dir',
              bundle,
              '--skills',
              '[{"name":"triage","required":true}]',
            ]
          : []),
        '--model',
        'bifrost/vertex/claude-opus-5-5',
        '--base-url',
        url,
        '--policy',
        'read-only',
        '--output',
        'stream-json',
        ...(preflight
          ? []
          : ['--export-session', session, '--usage-file', usage]),
      ],
      {
        cwd,
        timeout: 30000,
        env: {
          HOME: root,
          TMPDIR: root,
          PATH: process.env.PATH,
          DO_NOT_TRACK: '1',
          MOCK_URL: url,
          BIFROST_API_KEY: 'offline-only',
        },
      },
    );

    let stderr = '',
      pending = '';

    const tools = [];
    child.stderr.setEncoding('utf8').on('data', chunk => (stderr += chunk));
    child.stdout.setEncoding('utf8').on('data', chunk => {
      const now = performance.now();
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();

      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'assistant.delta' && event.text) first ??= now;
        if (event.type === 'tool.finished') tools.push(event);
        if (event.type === 'cli.result') result = {now, event};
      }
    });

    child.stdin.end(prompt);
    const [code] = await once(child, 'close');
    const end = performance.now();
    assert.equal(code, 0, stderr || JSON.stringify(result));
    assert.doesNotMatch(stderr, /blocked fetch:/);
    assert.ok(!readdirSync(root).some(name => name.startsWith('loop-task-')));
    const {requests} = await (await fetch(`${url}/__fake/requests`)).json();
    const calls = turns.length;
    assert.equal(requests.length, calls);
    assert.equal(arrivals.length, calls);
    assert.equal(finishes.length, calls);

    for (const request of requests) {
      assert.ok(request.stream && request.tools.length);
      assert.deepEqual(request.flags, []);
    }

    for (const tool of tools) assert.ok(tool.ok, tool.summary);
    assert.equal(tools.length, steps.flatMap(step => step.tools).length);
    assert.ok(first && result);
    assert.partialDeepStrictEqual(result.event, {
      status: 'completed',
      text: answer,
      usage: {calls, inputTokens: calls * 100, outputTokens: calls * 20},
    });

    if (persistent) assert.equal(result.event.usage.batching, undefined);
    else if (bin === binary) {
      const {rounds, parallelScripts} = result.event.usage.batching;
      assert.deepEqual(
        rounds.map(round => round.requested),
        steps.map(step => step.tools.length),
      );

      assert.equal(parallelScripts, review ? 1 : 0);
    }

    assert.deepEqual(result.event.artifacts, preflight ? {} : {session, usage});
    if (!preflight) checkArtifacts(session, usage, result.event);

    return {
      catalog: stderr.match(/catalog lookup/g)?.length ?? 0,
      request: arrivals[0] - start,
      // Response flushed → next request received, including local tool work.
      step: arrivals.slice(1).map((time, i) => time - finishes[i]),
      stream: first - finishes.at(-1),
      finalize: result.now - first,
      first: first - start,
      result: result.now - start,
      exit: end - start,
      shutdown: end - result.now,
    };
  } finally {
    server.close();
    rmSync(root, {recursive: true, force: true});
  }
}

function checkArtifacts(session, usage, result) {
  const calls = readFileSync(usage, 'utf8')
    .trim()
    .split('\n')
    .map(line => JSON.parse(line));

  assert.equal(calls.length, result.usage.calls);

  for (const call of calls) {
    assert.equal(call.threadId, result.sessionId);
    assert.ok(call.cost.total > 0);
  }

  assert.equal(
    calls.reduce((sum, c) => sum + c.cost.total, 0),
    result.usage.costUsd,
  );

  const {files, runtime} = readThreadBundle(readFileSync(session));
  assert.ok(runtime);
  const {events} = JSON.parse(Buffer.from(files.get('thread.json')).toString());
  assert.ok(JSON.stringify(events).includes(prompt));
  assert.ok(
    events.some(e => e.type === 'assistant.delta' && e.text === answer),
  );
}

const trials = Number(process.argv[2] ?? 7);
const suite = process.argv[3];
assert.ok(Number.isSafeInteger(trials) && trials > 0);
const scenarios = [
  {suite: 'micro', name: 'persistent', persistent: true},
  {suite: 'micro', name: 'ephemeral'},
  {suite: 'micro', name: 'stdio MCP', mcp: true},
  {suite: 'micro', name: 'MCP + skill', mcp: true, skills: true},
  {suite: 'micro', name: '10 reads', steps: reads},
  {suite: 'cold', name: 'preflight', preflight: true},
  {
    suite: 'cold',
    name: 'review',
    review: true,
    mcp: true,
    skills: true,
    steps: reviewSteps,
  },
].filter(s => !suite || s.suite === suite);

assert.ok(scenarios.length, 'Expected micro or cold');
const runs = scenarios.flatMap(scenario => {
  const current = {...scenario, bin: binary, rows: []};
  if (!process.env.BASELINE) return [current];

  return [
    current,
    {
      ...scenario,
      name: `${scenario.name} baseline`,
      bin: process.env.BASELINE,
      rows: [],
    },
  ];
});

// Older builds write snapshot refs even on read-only runs. Never benchmark them in the user's checkout.
const checkout =
  suite === 'micro' ? null : mkdtempSync(join(tmpdir(), 'loop-bench-repo-'));

try {
  if (checkout)
    execFileSync('git', ['clone', '--quiet', '--shared', repo, checkout]);

  for (let i = 0; i < trials; i++) {
    for (const run of i % 2 ? runs.toReversed() : runs) {
      run.rows.push(await trial(run));
    }
  }
} finally {
  if (checkout) rmSync(checkout, {recursive: true, force: true});
}

function summarize(values) {
  if (!values.length) return '—';
  values.sort((a, b) => a - b);
  const mid = Math.floor(values.length / 2);
  const median =
    values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;

  const p95 = values[Math.ceil(values.length * 0.95) - 1];

  return `${median.toFixed(1)} / ${p95.toFixed(1)}`;
}

const keys = Object.keys(runs[0].rows[0]);
const summary = [
  `### Headless CLI · ${process.platform} ${process.arch} · Node ${process.version}`,
  `Median / p95 in ms, ${trials} fresh launches per case. Step pools tool rounds; catalog counts attempts (${delay} ms 503).`,
  '',
  `| Scenario | ${keys.join(' | ')} |`,
  `| --- |${' ---: |'.repeat(keys.length)}`,
];

for (const run of runs) {
  const cells = keys.map(key => summarize(run.rows.flatMap(row => row[key])));
  summary.push(`| ${run.suite}: ${run.name} | ${cells.join(' | ')} |`);
}

console.log(summary.join('\n'));

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary.join('\n') + '\n');
}
