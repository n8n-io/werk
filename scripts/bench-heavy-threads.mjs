#!/usr/bin/env node
// Times what a long-time user waits for, in the real built app on a folder made by `seed:heavy`: launch, opening huge
// and ordinary threads until their transcript is on screen, and sending in a huge thread until the model is called and
// its reply shows. Each launch gets its own copy of the folder, so every "first open" is one.
//
//   pnpm --filter @n8n-werk/host seed:heavy /tmp/heavy/data --heavy 40 --mb 65 --min-mb 3 --small 2883 --projects 6 --worktrees 6
//   pnpm desktop:build
//   node scripts/bench-heavy-threads.mjs /tmp/heavy/data [--launches 3] [--build out] [--out result.json]
//
// To compare two versions, keep the other's build beside `out` in apps/desktop and name both: --build out-main,out
// Never point it at the app's real data folder: it copies the folder, but the threads would go to the fake model.
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';
import {parseArgs} from 'node:util';

import {createFakeModel} from '../.agents/skills/verify-werk/fake-model/server.mjs';
import {
  appTarget,
  Cdp,
  targets,
} from '../.agents/skills/verify-werk/lib/cdp.mjs';
import {seedFake} from '../.agents/skills/verify-werk/lib/seed.mjs';
import {freePort} from '../.agents/skills/verify-werk/lib/state.mjs';

const {values, positionals} = parseArgs({
  allowPositionals: true,
  options: {
    launches: {type: 'string', default: '3'},
    build: {type: 'string', default: 'out'},
    out: {type: 'string'},
  },
});

const source = positionals[0] && resolve(positionals[0]);

if (!source || !existsSync(source)) {
  console.error(
    'usage: bench-heavy-threads.mjs <seeded data folder> [--launches n] [--out file]',
  );

  process.exit(2);
}

const app = resolve(import.meta.dirname, '../apps/desktop');
const electron = createRequire(join(app, 'package.json'))('electron');
const builds = values.build.split(',');
const samples = Object.fromEntries(builds.map(b => [b, {}]));

function copyData(to) {
  // A clone where the file system can (APFS, Btrfs, XFS), else a plain copy.
  const args =
    process.platform === 'darwin'
      ? ['-cR', source, to]
      : ['-R', '--reflink=auto', source, to];

  execFileSync('cp', args);
  rmSync(join(to, 'database', 'pg', 'postmaster.pid'), {force: true});
}

async function launch(build, dataDir, {sidebar = true} = {}) {
  const port = await freePort(9500);
  const started = performance.now();
  const child = spawn(
    electron,
    [
      join(app, build, 'main/index.js'),
      `--user-data-dir=${dataDir}`,
      `--remote-debugging-port=${port}`,
      '--no-sandbox',
    ],
    {
      detached: process.platform !== 'win32',
      stdio: 'ignore',
      env: {
        ...process.env,
        N8N_WERK_SERVER: '1',
        TELEMETRY_DISABLED: '1',
        WERK_TEST: '1',
        WERK_UPDATE_FIRST_CHECK_MS: '600000',
      },
    },
  );

  while (performance.now() - started < 20_000) {
    const url = appTarget(await targets(port))?.webSocketDebuggerUrl;

    if (url) {
      const cdp = await Cdp.connect(url).catch(() => null);
      const ready = await cdp
        ?.evaluate(
          `(async () => (await window.n8nWerk?.getAppState())?.threads.length > 0 && (${!sidebar} || document.querySelector('[data-thread-row]') !== null))()`,
        )
        .catch(() => false);

      if (ready) return {child, cdp, ms: performance.now() - started};
      cdp?.close();
    }

    await delay(15);
  }

  await quit({child});
  throw new Error('the app was not ready in 20 s');
}

async function quit({child, cdp}) {
  cdp?.close();
  const exited = new Promise(r => child.once('exit', r));
  child.kill('SIGTERM');
  await Promise.race([exited, delay(8000)]);

  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {}
}

/** Opens a thread and resolves with the ms until its last turn has replaced the previous thread's on screen. */
const open = (cdp, id) =>
  cdp.evaluate(`(async () => {
    const last = () => [...document.querySelectorAll('[data-turn]')].at(-1)?.textContent ?? '';
    const frame = () => new Promise(r => requestAnimationFrame(r));
    const before = last();
    const t0 = performance.now();
    void window.n8nWerk.openThread(${JSON.stringify(id)});
    while (last() === before || last() === '') {
      if (performance.now() - t0 > 20000) throw new Error('thread did not show in 20 s: ' + ${JSON.stringify(id)});
      await frame();
    }
    const shown = performance.now() - t0;
    if ((await window.n8nWerk.getAppState()).activeThreadId !== ${JSON.stringify(id)}) throw new Error('another thread is open');
    return shown;
  })()`);

async function round(n, build) {
  const sample = (name, ms) => (samples[build][name] ??= []).push(ms);
  const dir = mkdtempSync(join(tmpdir(), 'werk-heavy-'));
  const dataDir = join(dir, 'data');
  copyData(dataDir);
  const model = createFakeModel();
  const modelPort = await freePort(9600);
  await new Promise(r => model.listen(modelPort, '127.0.0.1', r));
  let running;

  try {
    // Set up once and quit, so the timed launch is an ordinary one: with no model yet, the app shows its first-run page.
    running = await launch(build, dataDir, {sidebar: false});
    await seedFake(running.cdp, modelPort);
    await delay(500);
    await quit(running);
    running = await launch(build, dataDir);
    sample('launch to sidebar', running.ms);
    const {cdp} = running;
    await delay(1500);

    const threads = await cdp.evaluate(
      `(async () => (await window.n8nWerk.getAppState()).threads.map(t => ({id: t.id, title: t.title})))()`,
    );

    const heavy = threads
      .filter(t => /^Heavy \d+:/.test(t.title))
      .sort((a, b) => parseInt(a.title.slice(6)) - parseInt(b.title.slice(6)));

    const huge = heavy[0];
    const small = threads.filter(t => !t.title.startsWith('Heavy'));
    await open(cdp, small[0].id);
    await delay(300);

    sample('open huge thread, first', await open(cdp, huge.id));

    for (const t of heavy.slice(1, 9)) {
      sample('open heavy thread, first', await open(cdp, t.id));
      await delay(120);
    }

    // What opening the heavy ones left to do is done by then, so these are ordinary opens.
    await delay(3000);

    for (const t of small.slice(1, 9)) {
      sample('open small thread, first', await open(cdp, t.id));
      await delay(60);
    }

    for (const t of [huge, ...heavy.slice(1, 9)]) {
      sample('open heavy thread, again', await open(cdp, t.id));
      await delay(60);
    }

    const state = await cdp.evaluate(`(async () => {
      const t0 = performance.now();
      const s = await window.n8nWerk.getAppState();
      return {ms: performance.now() - t0, mb: JSON.stringify(s).length / 1e6, threads: s.threads.length};
    })()`);

    sample('app state for sidebar', state.ms);
    sample('app state size (MB)', state.mb);

    // Sending, and again as soon as the reply shows, in a thread opened before and in one that wasn't.
    for (const [thread, label] of [
      [huge, 'huge thread, first'],
      [huge, 'huge thread, follow-up'],
      [heavy[9], 'heavy thread, first'],
      [heavy[9], 'heavy thread, follow-up'],
    ]) {
      if (label.endsWith('first')) {
        await delay(1000);
        await open(cdp, small[9].id);
        await open(cdp, thread.id);
        await delay(400);
      }

      const reply = `Benchmark reply ${n} ${label}`;

      await fetch(`http://127.0.0.1:${modelPort}/__fake/script`, {
        method: 'POST',
        body: JSON.stringify({script: {turns: [{say: reply}]}}),
      });

      const sent = await cdp.evaluate(`(async () => {
        const at = Date.now();
        const text = ${JSON.stringify(`Benchmark send ${n} ${label}`)};
        const seen = needle => [...document.querySelectorAll('[data-turn]')].slice(-2).some(e => e.textContent.includes(needle));
        const wait = async needle => {
          const t0 = performance.now();
          while (!seen(needle)) {
            if (failed || performance.now() - t0 > 20000) throw failed ?? new Error('not shown: ' + needle);
            await new Promise(r => requestAnimationFrame(r));
          }
          return Date.now() - at;
        };
        // Queued, as the composer does while a turn is ending; one sent to an idle thread goes at once.
        let failed;
        window.n8nWerk.queueMessage({text, attachments: []}).catch(err => (failed = err));
        const message = await wait(text);
        return {at, message, reply: await wait(${JSON.stringify(reply)})};
      })()`);

      const {requests} = await (
        await fetch(`http://127.0.0.1:${modelPort}/__fake/requests`)
      ).json();

      const asked = requests.find(
        r => r.model === 'fake-main' && Date.parse(r.at) >= sent.at,
      );

      sample(`send in ${label}: message shows`, sent.message);
      sample(`send in ${label}: model called`, Date.parse(asked.at) - sent.at);

      sample(`send in ${label}: reply shows`, sent.reply);
    }
  } finally {
    if (running) await quit(running).catch(() => {});
    model.close();
    model.closeAllConnections?.();
    rmSync(dir, {recursive: true, force: true, maxRetries: 5});
  }
}

// One launch of each in turn, so a machine that slows down or warms up does so for all of them.
for (let n = 0; n < Number(values.launches); n++)
  for (const build of n % 2 ? builds.toReversed() : builds)
    await round(n, build);

const at = (sorted, q) => {
  const i = (sorted.length - 1) * q;

  return (sorted[Math.floor(i)] + sorted[Math.ceil(i)]) / 2;
};

const report = {};

for (const name of Object.keys(samples[builds[0]])) {
  report[name] = {n: samples[builds[0]][name].length};

  for (const build of builds) {
    const s = samples[build][name].toSorted((a, b) => a - b);
    report[name][`${build} median`] = +at(s, 0.5).toFixed(1);
    report[name][`${build} worst`] = +s.at(-1).toFixed(1);
  }
}

console.table(report);
if (values.out)
  writeFileSync(values.out, JSON.stringify({report, samples}, null, 2));
process.exit(0);
