import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before, test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

/** The real app, killed in the middle of its work and started again: what a user sees, and what was done. */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const WERKCTL = join(ROOT, '.agents/skills/verify-werk/werkctl.mjs');
const run = promisify(execFile);
const scripts = mkdtempSync(join(tmpdir(), 'werk-e2e-'));
let repo: string;

interface Request {
  model: string;
  messages: number;
  last: {role: string; text: string};
}

async function werkctl<T = Record<string, unknown>>(
  ...args: string[]
): Promise<T> {
  const {stdout} = await run(
    process.execPath,
    [WERKCTL, ...args, '--task', 'force-quit-e2e'],
    {cwd: ROOT, maxBuffer: 32 * 1024 * 1024},
  ).catch((err: {stdout?: string; message: string}) => {
    throw new Error(`werkctl ${args.join(' ')}: ${err.stdout || err.message}`);
  });

  return JSON.parse(stdout) as T;
}

let written = 0;

/** A file with the model's next replies. */
function replies(...turns: object[]): string {
  const file = join(scripts, `${++written}.json`);
  writeFileSync(file, JSON.stringify({turns}));

  return file;
}

const script = (title: string, code: string) => ({
  tools: [{name: 'run_script', args: {title, code}}],
});

async function until(check: () => unknown, what: string, ms = 20_000) {
  const deadline = Date.now() + ms;

  while (!(await check())) {
    assert.ok(Date.now() < deadline, `Timed out: ${what}`);
    await wait(200);
  }
}

/** What the window shows; nothing until it has drawn its page. */
const screen = async () => {
  try {
    const {lines} = await werkctl<{lines: string[]}>(
      'snapshot',
      '--root',
      'main',
    );

    return lines.join('\n');
  } catch (err) {
    if (String(err).includes('main: 0 matches')) return '';
    throw err;
  }
};

const shows = (text: string | RegExp) =>
  until(async () => {
    const now = await screen();

    return typeof text === 'string' ? now.includes(text) : text.test(now);
  }, `the screen shows ${text}`);

const sent = async () =>
  (await werkctl<{requests: Request[]}>('requests')).requests.filter(
    r => r.model === 'fake-main',
  );

/** A new thread with `message`, once the model's `turns` are loaded. */
async function start(message: string, ...turns: object[]) {
  await werkctl('press', 'Meta+N');
  await werkctl('model', replies(...turns));
  await werkctl('send', message);
}

async function crash(...next: object[]) {
  await werkctl('force-quit');
  await werkctl('launch', '--model', replies(...next));
}

const settled = () => werkctl('wait-settle', '--timeout', '20000');
const inRepo = (name: string) => join(repo, name);

before(async () => {
  await werkctl('launch', '--fresh');
  repo = (await werkctl<{path: string}>('seed', 'project', 'demo')).path;
});

after(async () => {
  await werkctl('cleanup');
  rmSync(scripts, {recursive: true, force: true});
});

test('cut off while the model thinks: it goes on by itself, and no finished step runs again', async () => {
  await start(
    'make two files',
    script('First', 'await sh("echo one >> one.txt")'),
    {say: 'Now the second.', hang: true},
  );

  await shows('Now the second.');
  await crash(script('Second', 'await sh("echo two >> two.txt")'), {
    say: 'Both files are there.',
  });

  await shows('Both files are there.');
  assert.equal(readFileSync(inRepo('one.txt'), 'utf8'), 'one\n');
  assert.equal(readFileSync(inRepo('two.txt'), 'utf8'), 'two\n');
});

test('cut off while a command runs: the model is told, and it is not run again', async () => {
  await start(
    'run the slow one',
    script('Slow', 'await sh("echo ran >> ran.txt; sleep 60")'),
  );

  await until(() => existsSync(inRepo('ran.txt')), 'the command runs');
  await crash({say: 'I looked: it had run.'});
  await shows('I looked: it had run.');
  assert.equal(readFileSync(inRepo('ran.txt'), 'utf8'), 'ran\n');
  assert.match((await sent()).at(-1)!.last.text, /stopped while this call/);
});

test('a message sent to a running turn is not lost', async () => {
  await start(
    'another slow one',
    script('Slow', 'await sh("echo go >> steered.txt; sleep 60")'),
  );

  await until(() => existsSync(inRepo('steered.txt')), 'the command runs');
  await werkctl('send', 'and say bye');
  await shows('and say bye');
  await crash({say: 'Bye then.'});
  await shows('Bye then.');
  assert.match((await sent()).at(-1)!.last.text, /and say bye/);
});

test('a question is still there after a crash, and its answer goes on with the turn', async () => {
  await start('pick a database', {
    tools: [
      {
        name: 'ask_user',
        args: {
          questions: [
            {
              type: 'choice',
              prompt: 'Which database?',
              options: [{label: 'Postgres'}, {label: 'SQLite'}],
            },
          ],
        },
      },
    ],
  });

  await shows('Which database?');
  await crash({expect: 'SQLite', say: 'Going with SQLite.'});
  await shows('Which database?');
  await werkctl('click', 'button', '/^SQLite/');
  await werkctl('click', 'button', 'Answer');
  await shows('Going with SQLite.');
});

test('after a normal quit the turn waits, and Continue goes on with it', async () => {
  await start(
    'make a file',
    script('Make', 'await sh("echo made >> made.txt")'),
    {say: 'Now the rest.', hang: true},
  );

  await shows('Now the rest.');
  await werkctl('quit');
  await werkctl('launch', '--model', replies({say: 'All done.'}));
  await until(async () => /button "?Continue/.test(await screen()), 'Continue');
  const before = (await sent()).length;
  await wait(3_000);
  assert.equal((await sent()).length, before);
  await werkctl('click', 'button', '/^Continue$/');
  await shows('All done.');
  assert.equal(readFileSync(inRepo('made.txt'), 'utf8'), 'made\n');
});

test('a script cut off while it asks: its old question goes, and the new one can be answered', async () => {
  await werkctl('call', 'updateSettings', '[{"policy":"ask"}]').catch(() =>
    werkctl('seed', 'settings', '{"policy":"ask"}'),
  );

  const ask = script('Mark', 'await sh("echo yes >> asked.txt")');
  await start('mark it', ask);
  await shows('Run this command?');
  await crash({say: 'Asking again.', ...ask}, {say: 'Marked.'});
  await shows('Asking again.');
  await shows('Run this command?');
  assert.equal((await screen()).split('Run this command?').length - 1, 1);
  assert.equal(existsSync(inRepo('asked.txt')), false);
  await werkctl('click', 'button', 'Allow');
  await shows('Marked.');
  await settled();
  assert.equal(readFileSync(inRepo('asked.txt'), 'utf8'), 'yes\n');
});
