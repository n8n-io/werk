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
import {homedir, tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

import type {Case} from './case.ts';
import {docker, dockerOk, exists, removeContainer} from './docker.ts';
import {archive, ensureCommits} from './git.ts';

/** Every image starts here: Debian with Node 24, git, build tools and procps. */
const BASE_IMAGE = 'node:24-bookworm';

/** Bump to rebuild the base image when its recipe below changes. */
const RECIPE = 3;

/**
 * Package managers corepack downloads during setup (each repo pins its own pnpm), shared by every attempt. Setup
 * writes to it; the agent and the grader mount it read-only, since they have no network to download with.
 */
export const COREPACK_VOLUME = 'loop-evals-corepack';

/**
 * Packages every install shares, so each is downloaded once. Only setup mounts it: it can hold published versions of
 * the packages under test, fix included.
 */
const STORE_VOLUME = 'loop-evals-pnpm-store';
const PNPM_STORE = '/opt/pnpm-store';

/** Setup installs a whole monorepo, so it gets more room than an attempt, but the same lack of privileges. */
const PREP_LIMITS = [
  '--cap-drop',
  'ALL',
  '--security-opt',
  'no-new-privileges',
  '--pids-limit',
  '8192',
  '--memory',
  process.env.LOOP_EVALS_PREP_MEMORY ?? '8g',
];

const hash = (...parts: (string | Buffer)[]) => {
  const h = createHash('sha256');
  for (const p of parts) h.update(p);

  return h.digest('hex').slice(0, 12);
};

async function build(tag: string, context: string): Promise<void> {
  const r = await docker(['build', '--quiet', '-t', tag, context], {
    timeoutMs: 60 * 60_000,
  });

  if (r.code !== 0)
    throw new Error(
      `Building ${tag} failed:\n${`${r.stdout}\n${r.stderr}`.trim().slice(-4000)}`,
    );
}

/**
 * The CLI under test, installed for Linux in a volume that attempts mount read-only at /opt/loop. Keyed by the
 * tarball's hash, so every build of Loop gets its own and case images never need rebuilding for a new CLI.
 */
export async function prepareCli(
  tarball: string,
): Promise<{volume: string; image: string}> {
  const id = hash(readFileSync(tarball));
  const image = `loop-evals-cli:${id}`;
  const volume = `loop-evals-cli-${id}`;

  if (!(await exists('image', image))) {
    const ctx = mkdtempSync(join(tmpdir(), 'loop-evals-cli-'));

    try {
      copyFileSync(tarball, join(ctx, 'loop-cli.tgz'));
      copyFileSync(
        fileURLToPath(new URL('relay.mjs', import.meta.url)),
        join(ctx, 'relay.mjs'),
      );

      writeFileSync(
        join(ctx, 'Dockerfile'),
        [
          `FROM ${BASE_IMAGE}`,
          'COPY loop-cli.tgz /tmp/loop-cli.tgz',
          // npm fetches the CLI's native dependencies (ripgrep, sharp…) for Linux here, so attempts need no network.
          'RUN npm install --global --prefix /opt/loop --no-audit --no-fund /tmp/loop-cli.tgz && rm /tmp/loop-cli.tgz',
          'COPY relay.mjs /opt/loop/relay.mjs',
          '',
        ].join('\n'),
      );

      await build(image, ctx);
    } finally {
      rmSync(ctx, {recursive: true, force: true});
    }
  }

  if (!(await exists('volume', volume))) {
    await dockerOk(['volume', 'create', volume]);
    // An empty named volume takes the image's content at the mount point on first use.
    await dockerOk(['run', '--rm', '-v', `${volume}:/opt/loop`, image, 'true']);
  }

  return {volume, image};
}

/** The one image every attempt starts from: tools and settings, no repo. */
export async function prepareBase(): Promise<string> {
  const shim = readFileSync(
    fileURLToPath(new URL('script-shim.sh', import.meta.url)),
  );

  const tag = `loop-evals-base:${hash(String(RECIPE), BASE_IMAGE, shim)}`;
  if (await exists('image', tag)) return tag;
  const ctx = mkdtempSync(join(tmpdir(), 'loop-evals-base-'));

  try {
    writeFileSync(join(ctx, 'script-shim.sh'), shim);
    writeFileSync(
      join(ctx, 'Dockerfile'),
      [
        `FROM ${BASE_IMAGE}`,
        'ENV CI=1 ELECTRON_SKIP_BINARY_DOWNLOAD=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0 COREPACK_HOME=/opt/corepack',
        // Loop's local terminals run under `script` on Linux; see script-shim.sh.
        'COPY --chmod=755 script-shim.sh /usr/local/bin/script',
        // /work is owned by node so a fresh volume mounted there is too.
        'RUN corepack enable && mkdir -p /opt/corepack /work && chown node:node /opt/corepack /work' +
          " && git config --system user.name 'Loop evals' && git config --system user.email evals@loop.invalid" +
          " && git config --system init.defaultBranch main && git config --system safe.directory '*'",
        'WORKDIR /work',
        'USER node',
        '',
      ].join('\n'),
    );

    await build(tag, ctx);
  } finally {
    rmSync(ctx, {recursive: true, force: true});
  }

  return tag;
}

/** A case's checkout for one attempt: a volume holding the repo at its base commit, set up. */
export interface Workspace {
  volume: string;
  /** The commit everything after setup is measured from. */
  baseCommit: string;
  /** How long this attempt waited for it: a copy, plus the install when the case had none ready. */
  prepMs: number;
}

/** Where the installs that finished are recorded; a volume without its record was interrupted and is made again. */
const READY =
  process.env.LOOP_EVALS_READY_CACHE ??
  join(homedir(), '.cache', 'n8n-werk', 'evals', 'ready');

const making = new Map<string, Promise<Workspace>>();
let lastInstall: Promise<unknown> = Promise.resolve();

/**
 * The case's repo at its base commit with setup done, kept between runs and never handed to an agent: attempts work on
 * copies (see copyWorkspace). Its name covers everything it's made from, so a changed setup or commit gets a new one.
 * Installs run one at a time: they share a download cache, and several at once can run Docker out of memory.
 */
export function readyWorkspace(
  c: Case,
  image: string,
  container: string,
  /** Called when this attempt's own install begins, after any it queued behind. */
  onInstall: () => void,
): Promise<Workspace> {
  const prefix = `loop-evals-ready-${c.id}-`;
  const volume =
    prefix + hash(JSON.stringify([image, c.repo.name, c.repo.base, c.setup]));

  let ready = making.get(volume);

  if (!ready) {
    ready = findReady(volume).then(found => {
      if (found) return found;
      const install = lastInstall.then(async () => {
        onInstall();
        await removeOthers(prefix);
        const made = await installWorkspace(c, image, container, volume);
        mkdirSync(READY, {recursive: true});
        writeFileSync(
          join(READY, volume + '.json'),
          JSON.stringify({baseCommit: made.baseCommit}),
        );

        return made;
      });

      lastInstall = install.catch(() => {});

      return install;
    });

    making.set(volume, ready);
    // A failed install (say, a dropped connection) is tried again by the next attempt.
    ready.catch(() => making.delete(volume));
  }

  return ready;
}

/** A new volume belongs to root, and setup runs as node. */
async function prepareStore(image: string): Promise<void> {
  if (await exists('volume', STORE_VOLUME)) return;
  await dockerOk([
    'run',
    '--rm',
    '-u',
    'root',
    '-v',
    `${STORE_VOLUME}:${PNPM_STORE}`,
    image,
    'chown',
    'node:node',
    PNPM_STORE,
  ]);
}

async function findReady(volume: string): Promise<Workspace | null> {
  const record = join(READY, volume + '.json');
  if (!existsSync(record) || !(await exists('volume', volume))) return null;
  const {baseCommit} = JSON.parse(readFileSync(record, 'utf8')) as {
    baseCommit: string;
  };

  return {volume, baseCommit, prepMs: 0};
}

/** Removes the case's older installs, a couple of GB each, and one that was interrupted. */
async function removeOthers(prefix: string): Promise<void> {
  const {stdout} = await docker(['volume', 'ls', '--format', '{{.Name}}']);

  for (const v of stdout.split('\n').filter(n => n.startsWith(prefix))) {
    rmSync(join(READY, v + '.json'), {force: true});
    await removeVolume(v);
  }
}

/**
 * Unpacks the case's repo at its base commit into a new volume and runs its setup there, with network. The tree comes
 * from the host's git cache, so containers need no GitHub credentials, and it's committed as a repo with one commit and
 * no history, so the agent can't find the answer in a later commit.
 */
async function installWorkspace(
  c: Case,
  image: string,
  name: string,
  volume: string,
): Promise<Workspace> {
  const started = Date.now();
  const repo = await ensureCommits(c.repo.name, [c.repo.base]);
  const ctx = mkdtempSync(join(tmpdir(), 'loop-evals-src-'));
  await removeVolume(volume);
  await dockerOk(['volume', 'create', volume]);
  await prepareStore(image);

  try {
    const tar = join(ctx, 'src.tar');
    await archive(repo, c.repo.base, tar);
    const script = [
      'set -e',
      'tar -x -C /work',
      ...c.setup,
      // Committed after setup, so what setup leaves that .gitignore misses isn't counted as the agent's change.
      "git init --quiet && git add -A && git commit --quiet --no-verify -m 'Start'",
      'git rev-parse HEAD',
    ].join('\n');

    const r = await docker(
      [
        'run',
        '--rm',
        '-i',
        '--name',
        name + '-prep',
        ...PREP_LIMITS,
        '-v',
        `${volume}:/work`,
        '-v',
        `${COREPACK_VOLUME}:/opt/corepack`,
        '-v',
        `${STORE_VOLUME}:${PNPM_STORE}`,
        // pnpm 11 and later read pnpm_config_*, older ones npm_config_*.
        '-e',
        `npm_config_store_dir=${PNPM_STORE}`,
        '-e',
        `pnpm_config_store_dir=${PNPM_STORE}`,
        image,
        'sh',
        '-c',
        script,
      ],
      {
        input: readFileSync(tar),
        timeoutMs: 45 * 60_000,
        // Killing the docker client leaves the container running, and holding the volume.
        onTimeout: () => removeContainer(name + '-prep'),
      },
    );

    if (r.code !== 0) {
      await removeVolume(volume);
      throw new Error(
        `Setting up ${c.id} failed${r.timedOut ? ' (timed out)' : ''}:\n${`${r.stdout}\n${r.stderr}`.trim().slice(-4000)}`,
      );
    }

    const baseCommit = r.stdout.trim().split('\n').pop() ?? '';
    if (!/^[0-9a-f]{40}$/.test(baseCommit))
      throw new Error(`Setting up ${c.id} gave no base commit.`);

    return {volume, baseCommit, prepMs: Date.now() - started};
  } finally {
    rmSync(ctx, {recursive: true, force: true});
  }
}

/** A copy of a ready workspace, for one attempt's agent or for grading it, so neither sees what another run left. */
export async function copyWorkspace(
  from: Workspace,
  image: string,
  volume: string,
): Promise<Workspace> {
  const started = Date.now();
  await removeVolume(volume);
  await dockerOk(['volume', 'create', volume]);
  await dockerOk(
    [
      'run',
      '--rm',
      '--name',
      volume + '-copy',
      '--network',
      'none',
      ...PREP_LIMITS,
      '-v',
      `${from.volume}:/from:ro`,
      '-v',
      `${volume}:/work`,
      image,
      'cp',
      '-a',
      '/from/.',
      '/work/',
    ],
    {timeoutMs: 15 * 60_000},
  );

  return {...from, volume, prepMs: Date.now() - started};
}

export async function removeVolume(volume: string): Promise<void> {
  await docker(['volume', 'rm', '-f', volume]);
}
