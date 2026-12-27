// Runs electron-vite in watch mode against a warm embedded Postgres cluster and treats Ctrl+C
// as a clean exit, so pnpm doesn't report ELIFECYCLE / ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL on shutdown.
import {execFileSync, spawn} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, rmSync, unlinkSync} from 'node:fs';
import {createRequire} from 'node:module';
import {createServer} from 'node:net';
import {homedir, userInfo} from 'node:os';
import {dirname, join} from 'node:path';

import EmbeddedPostgres from 'embedded-postgres';

// macOS labels the Dock icon with the bundle name of the running binary, which in dev is
// node_modules' Electron.app ("Electron"). Rename that bundle so dev shows "n8n Werk" too.
if (process.platform === 'darwin') {
  try {
    const binary = createRequire(import.meta.url)('electron');
    const plist = join(dirname(dirname(binary)), 'Info.plist');

    for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
      try {
        execFileSync('plutil', ['-replace', key, '-string', 'n8n Werk', plist]);
      } catch {}
    }
  } catch {}
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();

      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Could not find free port.')));

        return;
      }

      const {port} = addr;
      server.close(err => (err ? reject(err) : resolve(port)));
    });
  });
}

function devPgDirFor(product) {
  if (process.platform === 'darwin') {
    return join(
      homedir(),
      'Library',
      'Application Support',
      product,
      'embedded-pg',
    );
  }

  if (process.platform === 'win32') {
    return join(
      process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
      product,
      'embedded-pg',
    );
  }

  return join(
    process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
    product,
    'embedded-pg',
  );
}

function defaultDevPgDir() {
  const werkDir = devPgDirFor('n8n Werk Dev');
  const legacyDir = devPgDirFor('n8n Loop Dev');

  return !existsSync(werkDir) && existsSync(legacyDir) ? legacyDir : werkDir;
}

function normalizeDevArgs(argv) {
  const out = [];
  let userDataDir;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg.startsWith('--user-data-dir=')) {
      const value = arg.slice('--user-data-dir='.length).trim();
      if (!value) throw new Error('--user-data-dir requires a non-empty path.');
      userDataDir = value;
      out.push(`--user-data-dir=${value}`);
    } else if (arg === '--user-data-dir') {
      const next = argv[i + 1];
      const value = next && !next.startsWith('-') ? next.trim() : '';
      if (!value) throw new Error('--user-data-dir requires a non-empty path.');
      userDataDir = value;
      out.push(`--user-data-dir=${value}`);
      i++;
    } else {
      out.push(arg);
    }
  }

  return {args: out, userDataDir};
}

function resolveDevPgDir(userDataDir, env = process.env) {
  const explicitDir =
    env.N8N_WERK_DEV_PG_DIR?.trim() || env.N8N_LOOP_DEV_PG_DIR?.trim();

  if (explicitDir) return explicitDir;

  if (userDataDir) return join(userDataDir, 'embedded-pg');

  return defaultDevPgDir();
}

const PG_SHMEM_HEADER_SIZES = new Set([56, 40]);

function parsePostmasterShmId(pidContent) {
  const line = pidContent.split(/\r?\n/)[6]?.trim();
  const match = line ? /^\d+\s+(\d+)$/.exec(line) : null;
  const id = match ? Number(match[1]) : NaN;

  return Number.isInteger(id) && id > 0 ? id : null;
}

function isSysvShmExhaustedError(text) {
  return (
    (/could not create shared memory segment/i.test(text) ||
      /shmget\([^)]*\)/i.test(text)) &&
    /No space left on device|ENOSPC|SHMMNI/i.test(text)
  );
}

function listSysvShmSegments() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return [];

  try {
    const out = execFileSync(
      'ipcs',
      process.platform === 'darwin' ? ['-ma'] : ['-m'],
      {encoding: 'utf8', timeout: 2_000, stdio: ['ignore', 'pipe', 'ignore']},
    );

    const segments = [];

    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();

      if (process.platform === 'darwin') {
        if (!line.startsWith('m ')) continue;
        const parts = line.split(/\s+/);
        if (parts.length < 14) continue;

        const id = Number(parts[1]);
        const mode = parts[3] ?? '';
        const owner = parts[4] ?? '';
        const nattch = Number(parts[8]);
        const segsz = Number(parts[9]);
        const dtime = parts[13] ?? '';

        if (
          Number.isInteger(id) &&
          Number.isInteger(nattch) &&
          Number.isInteger(segsz)
        ) {
          segments.push({
            id,
            owner,
            mode,
            nattch,
            segsz,
            detached: dtime !== '' && dtime !== 'no-entry',
            markedDest: mode.startsWith('D'),
          });
        }
      } else {
        if (!line.startsWith('0x')) continue;
        const parts = line.split(/\s+/);
        if (parts.length < 6) continue;

        const id = Number(parts[1]);
        const owner = parts[2] ?? '';
        const mode = parts[3] ?? '';
        const segsz = Number(parts[4]);
        const nattch = Number(parts[5]);
        const status = parts[6] ?? '';

        if (
          Number.isInteger(id) &&
          Number.isInteger(nattch) &&
          Number.isInteger(segsz)
        ) {
          segments.push({
            id,
            owner,
            mode,
            nattch,
            segsz,
            detached: true,
            markedDest: status.includes('dest'),
          });
        }
      }
    }

    return segments;
  } catch {
    return [];
  }
}

function removeShmId(id) {
  try {
    execFileSync('ipcrm', ['-m', String(id)], {
      timeout: 2_000,
      stdio: 'ignore',
    });

    return true;
  } catch {
    return false;
  }
}

function removeOrphanedShmSegment(shmid) {
  if (!shmid || (process.platform !== 'darwin' && process.platform !== 'linux'))
    return false;

  const seg = listSysvShmSegments().find(s => s.id === shmid);
  if (!seg || seg.nattch !== 0 || seg.markedDest) return false;

  return removeShmId(shmid);
}

function reclaimOrphanedPostgresShmSegments() {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return 0;

  let currentUser;

  try {
    currentUser = userInfo().username;
  } catch {
    return 0;
  }

  const expectedMode = process.platform === 'darwin' ? '--rw-------' : '600';
  let removed = 0;

  for (const seg of listSysvShmSegments()) {
    if (
      seg.owner === currentUser &&
      seg.nattch === 0 &&
      PG_SHMEM_HEADER_SIZES.has(seg.segsz) &&
      seg.mode === expectedMode &&
      seg.detached &&
      !seg.markedDest &&
      removeShmId(seg.id)
    ) {
      removed++;
    }
  }

  if (removed > 0) {
    console.log(
      `[dev] Reclaimed ${removed} orphaned PostgreSQL System V shared memory segment${removed === 1 ? '' : 's'}`,
    );
  }

  return removed;
}

function clearStalePid(pgDir) {
  const pidFile = join(pgDir, 'postmaster.pid');
  if (!existsSync(pidFile)) return;

  try {
    const content = readFileSync(pidFile, 'utf8');
    const pid = Number(content.split(/\r?\n/, 1)[0]?.trim());
    const shmid = parsePostmasterShmId(content);

    if (!Number.isInteger(pid) || pid <= 0) {
      removeOrphanedShmSegment(shmid);
      unlinkSync(pidFile);

      return;
    }

    try {
      process.kill(pid, 0);
    } catch (err) {
      if (err?.code !== 'EPERM') {
        removeOrphanedShmSegment(shmid);
        unlinkSync(pidFile);
      }
    }
  } catch {}
}

async function startDevPostgres(userDataDir) {
  // Respect an explicit external Postgres URL when the developer already runs one.
  const pgUrl =
    process.env.N8N_WERK_LOCAL_PG_URL?.trim() ||
    process.env.N8N_LOOP_LOCAL_PG_URL?.trim();

  if (pgUrl) {
    return {
      url: pgUrl,
      stop: async () => {},
    };
  }

  const databaseDir = resolveDevPgDir(userDataDir);
  mkdirSync(databaseDir, {recursive: true, mode: 0o700});
  clearStalePid(databaseDir);

  const port = await findFreePort();
  const user = 'postgres';
  const password = 'loop-local-pg';
  const logLines = [];
  const pg = new EmbeddedPostgres({
    databaseDir,
    port,
    user,
    password,
    authMethod: 'password',
    persistent: true,
    postgresFlags: ['-c', 'listen_addresses=127.0.0.1'],
    onLog: line => {
      logLines.push(String(line));
      if (logLines.length > 40) logLines.splice(0, logLines.length - 40);
    },
    onError: err => console.error('[dev-pg]', err),
  });

  const runWithShmRecovery = async (step, beforeRetry) => {
    try {
      await step();
    } catch (err) {
      const text = [
        err instanceof Error ? err.message : String(err ?? ''),
        ...logLines,
      ].join('\n');

      if (
        !isSysvShmExhaustedError(text) ||
        reclaimOrphanedPostgresShmSegments() === 0
      ) {
        throw err;
      }

      beforeRetry?.();
      await step();
    }
  };

  if (!existsSync(join(databaseDir, 'PG_VERSION'))) {
    await runWithShmRecovery(
      () => pg.initialise(),
      () => {
        if (!existsSync(join(databaseDir, 'PG_VERSION'))) {
          rmSync(databaseDir, {recursive: true, force: true});
          mkdirSync(databaseDir, {recursive: true, mode: 0o700});
        }
      },
    );
  }

  await runWithShmRecovery(() => pg.start());
  const url = `postgres://${user}:${password}@127.0.0.1:${port}/postgres`;
  console.log(`[dev] Postgres ready on 127.0.0.1:${port}`);

  let stopped = false;

  return {
    url,
    stop: async () => {
      if (stopped) return;
      stopped = true;
      await pg.stop().catch(() => {});
    },
  };
}

const {args: forwardedArgs, userDataDir} = normalizeDevArgs(
  process.argv.slice(2),
);

const pg = await startDevPostgres(userDataDir);

const child = spawn('electron-vite', ['dev', '--watch', ...forwardedArgs], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    N8N_WERK_LOCAL_PG_URL: pg.url,
    N8N_LOOP_LOCAL_PG_URL: pg.url,
  },
});

let stopping = false;

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    // The terminal already sends SIGINT to the child too; forward in case it didn't.
    stopping = true;
    if (child.exitCode === null) child.kill(signal);
  });
}

child.on('exit', async (code, signal) => {
  await pg.stop();
  if (stopping || signal === 'SIGINT' || signal === 'SIGTERM') process.exit(0);
  process.exit(code ?? 1);
});
