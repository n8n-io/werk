import {execFileSync} from 'node:child_process';
// Per-checkout state: where the test instance's folders live, which ports and pids it uses.
// $TMPDIR/loop-verify/<hash of the checkout path>/ holds state.json, data/, home/, repos/, logs/, fake-model/.
import {createHash} from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

/** The skill's own folder. */
export const SKILL_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The checkout whose dev build is driven: the one this skill sits in, unless LOOPCTL_CHECKOUT says otherwise. */
export const CHECKOUT = realpathSync(
  process.env.LOOPCTL_CHECKOUT ?? join(SKILL_DIR, '..', '..', '..'),
);

export const HASH = createHash('sha1')
  .update(CHECKOUT)
  .digest('hex')
  .slice(0, 10);

export const STATE_DIR = join(
  process.env.LOOPCTL_STATE_ROOT ?? join(tmpdir(), 'loop-verify'),
  HASH,
);

export const paths = {
  state: join(STATE_DIR, 'state.json'),
  data: join(STATE_DIR, 'data'),
  home: join(STATE_DIR, 'home'),
  repos: join(STATE_DIR, 'repos'),
  logs: join(STATE_DIR, 'logs'),
  appLog: join(STATE_DIR, 'logs', 'app.log'),
  fakeLog: join(STATE_DIR, 'logs', 'fake-model.log'),
  requests: join(STATE_DIR, 'fake-model', 'requests.jsonl'),
  fakeDir: join(STATE_DIR, 'fake-model'),
};

/** The main checkout of this repository (for local-only files like models.json that a worktree doesn't have). */
export function mainCheckout() {
  try {
    const common = execFileSync(
      'git',
      ['rev-parse', '--path-format=absolute', '--git-common-dir'],
      {cwd: CHECKOUT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore']},
    ).trim();

    return dirname(common);
  } catch {
    return CHECKOUT;
  }
}

export function readState() {
  try {
    return JSON.parse(readFileSync(paths.state, 'utf8'));
  } catch {
    return null;
  }
}

export function writeState(state) {
  mkdirSync(STATE_DIR, {recursive: true});
  writeFileSync(paths.state, JSON.stringify(state, null, 2) + '\n');
}

/** Whether a process we recorded is still alive (signal 0 checks without killing; ps is blocked in sandboxes). */
export function alive(pid) {
  if (!pid) return false;

  try {
    process.kill(pid, 0);

    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

function portFree(port) {
  return new Promise(resolve => {
    const server = createServer()
      .once('error', () => resolve(false))
      .once('listening', () => server.close(() => resolve(true)))
      .listen(port, '127.0.0.1');
  });
}

/** The first free port on 127.0.0.1 from `start`, skipping `avoid`. */
export async function freePort(start, avoid = []) {
  for (let p = start; p < start + 200; p++)
    if (!avoid.includes(p) && (await portFree(p))) return p;

  throw new Error(`no free port in ${start}-${start + 199}`);
}

/** Realpath when the path exists, so /var and /private/var compare equal. */
export function real(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

export {existsSync};
