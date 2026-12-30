import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';

import type {CoreEvent} from '@n8n-werk/protocol';

import {migrate} from '../src/data/pg/migrations.ts';
import {ServerSql} from '../src/data/pg/server-sql.ts';

/** Kills the app before and after every save of a turn, starts it again, and checks what is left. */
const here = fileURLToPath(new URL('.', import.meta.url));
const AT_ONCE = 5;

function start(args: string[]): Promise<string | number | null> {
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      new URL('../raw-loader.mjs', import.meta.url).href,
      join(here, 'crash-child.ts'),
      ...args,
    ],
    {stdio: ['ignore', 'ignore', 'pipe'], cwd: join(here, '..')},
  );

  let err = '';
  child.stderr.on('data', d => {
    err += String(d);
  });

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Never finished: ${args.join(' ')}\n${err}`));
    }, 60_000);

    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      if (code) reject(new Error(`Failed: ${args.join(' ')}\n${err}`));
      else resolve(signal ?? code);
    });
  });
}

let runs = 0;
const schema = `crash_${process.pid}`;

async function crashAt(backend: string, kills: number[]): Promise<number> {
  const dir = mkdtempSync(join(tmpdir(), 'werk-crash-'));
  const where = [schema, `account-${++runs}`];
  const what = `${backend}, killed at ${kills.join(' then ')}`;

  try {
    for (const at of kills) await start([dir, backend, String(at), ...where]);
    // A kill past the last save lets that start finish by itself.
    if (!existsSync(join(dir, 'result.json')))
      assert.equal(await start([dir, backend, '0', ...where]), 0);

    const {saves, history, events} = JSON.parse(
      readFileSync(join(dir, 'result.json'), 'utf8'),
    ) as {saves: number; history: unknown[]; events: CoreEvent[]};

    const ran = readFileSync(join(dir, 'effects.txt'), 'utf8')
      .trim()
      .split('\n');

    assert.equal(new Set(ran).size, ran.length, `ran twice: ${ran} (${what})`);

    const results = (history as {role: string; content: never}[]).flatMap(m =>
      m.role === 'tool'
        ? (m.content as {toolCallId: string; output: unknown}[])
        : [],
    );

    assert.deepEqual(
      results.map(r => r.toolCallId),
      ['one', 'two', 'three'],
      `every call has one result (${what})`,
    );

    for (const {toolCallId, output} of results)
      assert.ok(
        ran.includes(toolCallId) ||
          /cut off|not run|stopped/i.test(JSON.stringify(output)),
        `${toolCallId} never ran and nobody was told (${what})`,
      );

    const starts = events.filter(e => e.type === 'turn.started');
    assert.equal(
      starts.filter(e => e.text === 'Do it').length,
      1,
      `the message is there once (${what})`,
    );

    const last = events.findLast(e => e.type === 'turn.finished');
    assert.equal(last?.type === 'turn.finished' && last.status, 'completed');
    const seqs = events.map(e => e.seq);
    assert.deepEqual(
      seqs,
      [...new Set(seqs)].toSorted((a, b) => a - b),
      `events are in order, each once (${what})`,
    );

    return saves;
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

async function all(jobs: (() => Promise<unknown>)[]): Promise<void> {
  const failed: string[] = [];
  const next = jobs.values();

  await Promise.all(
    Array.from({length: AT_ONCE}, async () => {
      for (const job of next)
        await job().catch((err: Error) => failed.push(err.message));
    }),
  );

  assert.equal(failed.length, 0, failed.join('\n\n'));
}

const onlyBackend = process.env['CRASH_TEST_BACKEND'];

for (const backend of [
  'files',
  ...(process.env['LOOP_TEST_PG_URL'] ? ['postgres'] : []),
].filter(b => !onlyBackend || b === onlyBackend))
  test(
    `the app can be killed at any save on ${backend}, even twice`,
    {timeout: 600_000},
    async () => {
      if (backend === 'postgres') {
        const sql = new ServerSql(process.env['LOOP_TEST_PG_URL']!, schema);
        await migrate(sql);
        await sql.close();
      }

      const saves = await crashAt(backend, []);
      assert.ok(saves > 20);
      const points = Array.from({length: saves}, (_, i) => i + 1);

      await all([
        ...points.map(at => () => crashAt(backend, [at])),
        ...points
          .filter(at => at % 3 === 0)
          .map(at => () => crashAt(backend, [at, ((at * 7) % saves) + 1])),
      ]);
    },
  );
