// Checks the design of durable threads (docs/design/durable-threads.md) with TLC, in every order a crash, a sleep or a
// repeated request can happen: the rules hold, and without any one of them something breaks, so each is needed.
//
//   node scripts/check-durable-threads.mjs      needs Java 11 or later; downloads the checker once
import {execFile, execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {availableParallelism, tmpdir} from 'node:os';
import {join} from 'node:path';

const VERSION = 'v1.7.4';
const SHA256 =
  '936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88';

const ROOT = join(import.meta.dirname, '..');
const SPEC = join(ROOT, 'docs/design/durable-threads/DurableThreads.tla');
const CACHE = join(ROOT, 'node_modules/.cache/tla');

const INVARIANTS =
  'NoMessageLost NothingTwice ToolAtMostOnce OwnersInOrder SavedMeansSaved HonestState NothingUnanswered FinishIsHeard';

const base = {
  Messages: ['m1'],
  Asks: [],
  MaxTries: 5,
  MaxCrashes: 1,
  MaxExpiries: 1,
  Fenced: true,
  ReplayFirst: true,
  AtomicFinish: true,
  MarkCutOff: true,
};

const CASES = [
  {name: 'one message with a question', set: {Asks: ['m1']}, ends: true},
  {
    name: 'two messages, one with a question',
    set: {Messages: ['m1', 'm2'], Asks: ['m1']},
  },
  {
    name: 'two messages that all get answered',
    set: {Messages: ['m1', 'm2'], MaxExpiries: 0},
    ends: true,
  },
  {
    name: 'more crashes than tries',
    set: {Asks: ['m1'], MaxCrashes: 3, MaxExpiries: 0, MaxTries: 2},
  },
  {
    name: 'saves are not checked for their owner',
    set: {Fenced: false},
    breaks: /LogOnlyGrows|OwnersInOrder|SavedMeansSaved|NothingTwice/,
  },
  {
    name: 'a repeated save is refused',
    set: {ReplayFirst: false},
    breaks: /FinishIsHeard/,
  },
  {
    name: 'a thread is let go of while a message waits',
    set: {Messages: ['m1', 'm2'], AtomicFinish: false},
    breaks: /SeenBeforeRest/,
  },
  {
    name: 'a call that was cut off runs again',
    set: {MarkCutOff: false},
    breaks: /ToolAtMostOnce/,
  },
];

async function checker() {
  const jar = join(CACHE, `tla2tools-${VERSION}.jar`);
  const sum = file =>
    createHash('sha256').update(readFileSync(file)).digest('hex');

  if (existsSync(jar) && sum(jar) === SHA256) return jar;
  mkdirSync(CACHE, {recursive: true});
  const res = await fetch(
    `https://github.com/tlaplus/tlaplus/releases/download/${VERSION}/tla2tools.jar`,
  );

  if (!res.ok) throw new Error(`Couldn't download TLC: ${res.status}`);
  writeFileSync(jar, Buffer.from(await res.arrayBuffer()));

  if (sum(jar) !== SHA256) {
    rmSync(jar);
    throw new Error('The downloaded TLC is not the one expected');
  }

  return jar;
}

const value = v =>
  Array.isArray(v)
    ? `{${v.join(', ')}}`
    : typeof v === 'boolean'
      ? String(v).toUpperCase()
      : v;

function check(java, jar, {set, ends}, workers) {
  const dir = mkdtempSync(join(tmpdir(), 'werk-tla-'));
  copyFileSync(SPEC, join(dir, 'DurableThreads.tla'));
  writeFileSync(
    join(dir, 'M.cfg'),
    [
      'SPECIFICATION Spec',
      'CONSTANTS',
      '  Procs = {p1, p2}',
      ...Object.entries({...base, ...set}).map(
        ([k, v]) => `  ${k} = ${value(v)}`,
      ),
      'CHECK_DEADLOCK FALSE',
      `INVARIANTS ${INVARIANTS}`,
      `PROPERTIES SeenBeforeRest LeftAlone LogOnlyGrows${ends ? ' EverythingAnswered' : ''}`,
    ].join('\n'),
  );

  return new Promise(done => {
    execFile(
      java,
      [
        `-Djava.io.tmpdir=${dir}`,
        '-XX:+UseParallelGC',
        '-Xmx4g',
        '-cp',
        jar,
        'tlc2.TLC',
        '-workers',
        String(workers),
        '-config',
        'M.cfg',
        'DurableThreads.tla',
      ],
      {cwd: dir, maxBuffer: 64 * 1024 * 1024},
      (_err, out) => {
        rmSync(dir, {recursive: true, force: true});
        done(out);
      },
    );
  });
}

const java = process.env.JAVA_HOME
  ? join(process.env.JAVA_HOME, 'bin/java')
  : 'java';

execFileSync(java, ['-version'], {stdio: 'ignore'});
const jar = await checker();

const runCase = async (c, workers) => {
  const began = Date.now();
  const out = await check(java, jar, c, workers);
  const broken = /(?:Invariant|property) (\w+) is violated/.exec(out)?.[1];
  const states = /([\d,]+) distinct states found/.exec(
    out.slice(out.lastIndexOf('states generated')),
  )?.[1];

  const ok = c.breaks
    ? broken !== undefined && c.breaks.test(broken)
    : out.includes('No error has been found');

  return {
    c,
    ok,
    broken,
    states,
    out,
    sec: Math.round((Date.now() - began) / 1000),
  };
};

const cpus = availableParallelism();
const heavyIdx = CASES.findIndex(
  c => c.name === 'two messages, one with a question',
);

const heavy = CASES[heavyIdx];
const light = CASES.filter((_, i) => i !== heavyIdx);

// Run the single large state-space check alongside the 7 small checks instead of sequentially.
const [heavyRes, lightRes] = await Promise.all([
  runCase(heavy, Math.max(1, cpus - 1)),
  (async () => {
    const out = [];
    for (const c of light) out.push(await runCase(c, 1));

    return out;
  })(),
]);

const results = [...lightRes];
results.splice(heavyIdx, 0, heavyRes);

let failed = 0;

for (const {c, ok, broken, states, out, sec} of results) {
  if (!ok) failed++;
  console.log(
    `${ok ? 'ok  ' : 'FAIL'} ${c.breaks ? 'breaks if ' : ''}${c.name}: ${
      broken ? `${broken} is violated` : `${states ?? 'no'} states`
    } (${sec}s)`,
  );

  if (!ok) console.log(out.split('\n').slice(-60).join('\n'));
}

process.exit(failed ? 1 : 0);
