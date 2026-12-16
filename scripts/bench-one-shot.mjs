// pnpm --filter @n8n-loop/cli build && node --import tsx scripts/bench-one-shot.mjs [trials]
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {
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

const binary = fileURLToPath(
  new URL('../apps/cli/dist/loop.mjs', import.meta.url),
);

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

async function trial({bin, ephemeral, mcp, skills}) {
  const root = mkdtempSync(join(tmpdir(), 'loop-bench-'));
  const cwd = join(root, 'work');
  const session = join(root, 'run.loopthread');
  const usage = join(root, 'usage.jsonl');
  const server = createFakeModel();

  try {
    mkdirSync(cwd);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const seeded = await fetch(`${url}/__fake/script`, {
      method: 'POST',
      body: JSON.stringify({
        script: {turns: [{say: answer, usage: {input: 100, output: 20}}]},
      }),
    });

    assert.ok(seeded.ok, await seeded.text());
    let request, first, result;
    server.on('request', req => {
      if (req.url.endsWith('/chat/completions')) request = performance.now();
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
        ...(ephemeral
          ? ['--ephemeral']
          : ['--local', '--one-shot', '--data-dir', join(root, 'data')]),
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
        '--export-session',
        session,
        '--usage-file',
        usage,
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

    child.stderr.setEncoding('utf8').on('data', chunk => (stderr += chunk));
    child.stdout.setEncoding('utf8').on('data', chunk => {
      const now = performance.now();
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();

      for (const line of lines) {
        const event = JSON.parse(line);
        if (event.type === 'assistant.delta' && event.text) first ??= now;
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
    assert.equal(requests.length, 1);
    assert.ok(requests[0].stream && requests[0].tools.length);
    assert.ok(request && first && result);
    assert.partialDeepStrictEqual(result.event, {
      status: 'completed',
      text: answer,
      artifacts: {session, usage},
      usage: {calls: 1, inputTokens: 100, outputTokens: 20},
    });

    const call = JSON.parse(readFileSync(usage, 'utf8'));
    assert.equal(call.threadId, result.event.sessionId);
    assert.ok(call.cost.total > 0);
    assert.equal(call.cost.total, result.event.usage.costUsd);
    const {files, runtime} = readThreadBundle(readFileSync(session));
    assert.ok(runtime);
    const {events} = JSON.parse(
      Buffer.from(files.get('thread.json')).toString(),
    );

    assert.ok(JSON.stringify(events).includes(prompt));
    assert.ok(
      events.some(e => e.type === 'assistant.delta' && e.text === answer),
    );

    return {
      catalog: stderr.match(/catalog lookup/g)?.length ?? 0,
      request: request - start,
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

const trials = Number(process.argv[2] ?? 7);
assert.ok(Number.isSafeInteger(trials) && trials > 0);
console.log(
  process.version,
  process.platform,
  process.arch,
  `ms from launch; shutdown = exit − result; catalog = attempts (${delay} ms 503)`,
);

const builds = [
  {bin: binary, rows: []},
  {bin: binary, ephemeral: true, rows: []},
  {bin: binary, ephemeral: true, mcp: true, rows: []},
  {bin: binary, ephemeral: true, mcp: true, skills: true, rows: []},
];

if (process.env.BASELINE) builds.unshift({bin: process.env.BASELINE, rows: []});

for (let i = 0; i < trials; i++) {
  for (const build of builds) build.rows.push(await trial(build));
  builds.reverse();
}

for (const {bin, ephemeral, mcp, skills, rows} of builds) {
  console.log(
    bin,
    ephemeral ? '--ephemeral' : 'persistent',
    mcp ? '+ stdio MCP' : '',
    skills ? '+ staged skill' : '',
  );

  const median = {};

  for (const key of Object.keys(rows[0])) {
    const values = rows.map(row => row[key]).sort((a, b) => a - b);
    median[key] =
      (values[Math.floor((trials - 1) / 2)] + values[Math.floor(trials / 2)]) /
      2;
  }

  const table = {...rows, median};

  for (const row of Object.values(table)) {
    for (const key of Object.keys(row)) row[key] = Math.round(row[key]);
  }

  console.table(table);
}
