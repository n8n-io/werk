import assert from 'node:assert/strict';
import {type ChildProcess, spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, describe, test} from 'node:test';
import {fileURLToPath} from 'node:url';

import {ServerSql} from '@n8n-werk/host';

/**
 * Apps from before threads had a log, and this one, taking turns on the same data: whoever comes next reads and goes on
 * with all the other finished, also after a crash. Both older apps are checkouts, installed: WERK_OLDER_APP speaks host
 * API 2, which this app and server refuse, and WERK_APP_BEFORE_LOGS the current one.
 */
const NEW = fileURLToPath(new URL('../../../', import.meta.url)).replace(
  /\/$/,
  '',
);

const OLD = process.env.WERK_OLDER_APP!;
assert.ok(OLD, 'WERK_OLDER_APP says where the older app is');
const BEFORE_LOGS = process.env.WERK_APP_BEFORE_LOGS!;
assert.ok(BEFORE_LOGS, 'WERK_APP_BEFORE_LOGS says where the app is');
const PG_URL = process.env.LOOP_TEST_PG_URL;
const dirs: string[] = [];
const servers = new Set<ChildProcess>();

after(() => {
  for (const s of servers) s.kill('SIGKILL');
  for (const dir of dirs)
    rmSync(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
});

const node = (root: string, file: string, args: string[], said = 0) =>
  spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      '--import',
      '@n8n-werk/host/raw-loader',
      join(import.meta.dirname, file),
      root,
      ...args,
    ],
    {
      cwd: join(root, 'apps/server'),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {...process.env, SAID: String(said)},
    },
  );

interface Thread {
  history: {role: string; content: unknown}[];
  events: {seq: number; type: string; text?: string; status?: string}[];
}

type Step = [does: 'create' | 'say' | 'die', text?: string];

/** Starts the app once, for `steps`; the thread as it then is, unless the app was to die. */
async function app(
  root: string,
  where: string,
  dir: string,
  steps: Step[],
  /** Turns the thread should have before the first of `steps`. */
  said = 0,
) {
  const child = node(root, 'app.ts', [where, dir, JSON.stringify(steps)], said);
  let out = '';
  child.stdout.on('data', d => (out += String(d)));
  child.stderr.on('data', d => (out += String(d)));
  const timer = setTimeout(() => child.kill('SIGTERM'), 60_000);
  const [code, signal] = await new Promise<[number | null, string | null]>(
    resolve => child.on('close', (c, s) => resolve([c, s])),
  );

  clearTimeout(timer);

  if (steps.some(([does]) => does === 'die')) {
    assert.equal(signal, 'SIGKILL', out);

    return undefined;
  }

  assert.equal(code, 0, out);
  assert.doesNotMatch(out, /Couldn't save/, out);

  return JSON.parse(/^THREAD (.*)$/m.exec(out)![1]!) as Thread;
}

/** The thread holds `said` in order, each answered, or `cut` where the app died and its turn was kept. */
function holds(thread: Thread | undefined, said: string[], cut: string[] = []) {
  assert.ok(thread);
  const {events, history} = thread;
  assert.deepEqual(
    events.flatMap(e => (e.type === 'turn.started' ? [e.text] : [])),
    said,
  );

  assert.deepEqual(
    events.flatMap(e => (e.type === 'turn.finished' ? [e.status] : [])),
    said.map(s => (cut.includes(s) ? 'interrupted' : 'completed')),
  );

  const seqs = events.map(e => e.seq);
  assert.deepEqual(
    seqs,
    [...new Set(seqs)].sort((a, b) => a - b),
  );

  const model = JSON.stringify(history);
  let at = 0;

  for (const text of said) {
    at = model.indexOf(text, at);
    assert.notEqual(at, -1, `the model knows of "${text}", in its place`);
  }
}

const folder = () => {
  const dir = mkdtempSync(join(tmpdir(), 'werk-older-'));
  dirs.push(dir);

  return dir;
};

const CUT = 'run sleep 30!';

for (const kind of ['files', 'database'])
  describe(`an install with its data in ${kind}`, {concurrency: true}, () => {
    test('updated after a crash, gone back, and updated again', async () => {
      const dir = folder();
      await app(OLD, kind, dir, [['create'], ['say', 'one'], ['die', CUT]]);
      holds(
        await app(NEW, kind, dir, [['say', 'two']]),
        ['one', CUT, 'two'],
        [CUT],
      );

      holds(
        await app(OLD, kind, dir, [['say', 'three']]),
        ['one', CUT, 'two', 'three'],
        [CUT],
      );

      holds(
        await app(NEW, kind, dir, [['say', 'four']]),
        ['one', CUT, 'two', 'three', 'four'],
        [CUT],
      );
    });

    test('gone back right after this app crashed', async () => {
      const dir = folder();
      await app(NEW, kind, dir, [['create'], ['say', 'one'], ['die', CUT]]);
      holds(await app(OLD, kind, dir, [['say', 'two']]), ['one', 'two']);
      holds(await app(NEW, kind, dir, [['say', 'three']]), [
        'one',
        'two',
        'three',
      ]);
    });
  });

describe(
  'signed in to an account',
  {skip: !PG_URL && 'needs LOOP_TEST_PG_URL', concurrency: true},
  () => {
    async function account() {
      const db = `werk_older_${randomBytes(4).toString('hex')}`;
      const admin = new ServerSql(PG_URL!);
      await admin.exec(`create database ${db}`);
      await admin.close();
      const dir = folder();

      const serve = async (root: string) => {
        const child = node(root, 'serve.ts', [
          join(dir, 'cloud'),
          PG_URL!.replace(/\/[^/]*$/, `/${db}`),
        ]);

        servers.add(child);
        let out = '';
        child.stderr.on('data', d => (out += String(d)));
        const where = await new Promise<string>((resolve, reject) => {
          child.stdout.on('data', d => {
            out += String(d);
            const url = /SERVING (\S+)/.exec(out)?.[1];
            if (url) resolve(url);
          });

          child.on('exit', () => reject(new Error(out)));
        });

        return {
          where,
          stop: () =>
            new Promise<void>(resolve => {
              servers.delete(child);
              child.on('exit', () => resolve());
              child.kill('SIGKILL');
            }),
        };
      };

      return {dir, serve};
    }

    // The first server on a cluster makes roles that all its databases share.
    before(async () => {
      const {serve} = await account();
      await (await serve(NEW)).stop();
    });

    test('an older server and apps of both versions', async () => {
      const {dir, serve} = await account();
      const {where} = await serve(BEFORE_LOGS);
      await app(BEFORE_LOGS, where, dir, [['create'], ['say', 'one']]);
      holds(await app(NEW, where, dir, [['say', 'two']], 1), ['one', 'two']);
      holds(await app(BEFORE_LOGS, where, dir, [['say', 'three']]), [
        'one',
        'two',
        'three',
      ]);
    });

    test('this server and apps of both versions', async () => {
      const {dir, serve} = await account();
      const {where} = await serve(NEW);
      await app(BEFORE_LOGS, where, dir, [
        ['create'],
        ['say', 'one'],
        ['die', CUT],
      ]);

      // An older app holds its thread for a minute, in which it may still be running the turn.
      await new Promise(r => setTimeout(r, 61_000));
      holds(
        await app(NEW, where, dir, [['say', 'two']], 2),
        ['one', CUT, 'two'],
        [CUT],
      );

      holds(
        await app(BEFORE_LOGS, where, dir, [['say', 'three']]),
        ['one', CUT, 'two', 'three'],
        [CUT],
      );
    });

    test('an older app right after this one crashed', async () => {
      const {dir, serve} = await account();
      const {where} = await serve(NEW);
      await app(NEW, where, dir, [['create'], ['say', 'one']]);
      await app(NEW, where, dir, [['die', CUT]]);
      holds(await app(BEFORE_LOGS, where, dir, [['say', 'two']]), [
        'one',
        'two',
      ]);
    });

    test('the server is updated first, then the app', async () => {
      const {dir, serve} = await account();
      const older = await serve(BEFORE_LOGS);
      await app(BEFORE_LOGS, older.where, dir, [
        ['create'],
        ['say', 'one'],
        ['die', CUT],
      ]);

      await older.stop();
      const {where} = await serve(NEW);
      holds(
        await app(BEFORE_LOGS, where, dir, [['say', 'two']]),
        ['one', CUT, 'two'],
        [CUT],
      );

      holds(
        await app(NEW, where, dir, [['say', 'three']], 3),
        ['one', CUT, 'two', 'three'],
        [CUT],
      );
    });

    test('an older app is refused by an updated server, and its thread goes on once it is updated', async () => {
      const {dir, serve} = await account();
      const older = await serve(OLD);
      await app(OLD, older.where, dir, [
        ['create'],
        ['say', 'one'],
        ['die', CUT],
      ]);

      const diedAt = Date.now();
      await older.stop();
      const {where} = await serve(NEW);
      await assert.rejects(
        app(OLD, where, dir, [['say', 'refused']]),
        /too old for the host/,
      );

      // An older app holds its thread for a minute, in which it may still be running the turn.
      await new Promise(r => setTimeout(r, diedAt + 61_000 - Date.now()));
      holds(
        await app(NEW, where, dir, [['say', 'two']], 2),
        ['one', CUT, 'two'],
        [CUT],
      );
    });

    test('an app updated before its server keeps its turns, and sends them once the server is updated', async () => {
      const {dir, serve} = await account();
      const older = await serve(OLD);
      holds(await app(NEW, older.where, dir, [['create'], ['say', 'one']]), [
        'one',
      ]);

      await older.stop();
      const {where} = await serve(NEW);
      holds(await app(NEW, where, dir, [['say', 'two']], 1), ['one', 'two']);
      holds(await app(NEW, where, folder(), [['say', 'three']], 2), [
        'one',
        'two',
        'three',
      ]);
    });
  },
);
