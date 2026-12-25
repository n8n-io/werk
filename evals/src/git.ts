import {existsSync, mkdirSync} from 'node:fs';
import {homedir} from 'node:os';
import {join} from 'node:path';

import {run} from './docker.ts';

/** Bare repos holding only the commits cases pin, fetched one by one. */
const CACHE =
  process.env.LOOP_EVALS_GIT_CACHE ??
  join(homedir(), '.cache', 'n8n-werk', 'evals', 'git');

/** GitHub by default. `LOOP_EVALS_GIT_<OWNER>_<NAME>` (non-alphanumerics as _) points a repo somewhere else. */
function remoteUrl(repo: string): string {
  const key = 'LOOP_EVALS_GIT_' + repo.toUpperCase().replace(/[^A-Z0-9]/g, '_');

  return process.env[key] ?? `https://github.com/${repo}.git`;
}

async function git(
  dir: string,
  args: string[],
  input?: string,
): Promise<string> {
  const r = await run('git', ['-C', dir, ...args], {input});
  if (r.code !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr.trim()}`);

  return r.stdout;
}

/** The local bare repo for `repo`, holding each of `commits`. Fetches only what's missing. */
export async function ensureCommits(
  repo: string,
  commits: string[],
): Promise<string> {
  const dir = join(CACHE, repo.replace('/', '__') + '.git');

  if (!existsSync(dir)) {
    mkdirSync(dir, {recursive: true});
    await git(dir, ['init', '--quiet', '--bare']);
  }

  for (const sha of commits) {
    const has = await run('git', [
      '-C',
      dir,
      'cat-file',
      '-e',
      `${sha}^{commit}`,
    ]);

    if (has.code === 0) continue;
    // A commit by hash, without its history: the agent's checkout gets the tree only anyway.
    await git(dir, ['fetch', '--quiet', '--depth=1', remoteUrl(repo), sha]);
  }

  return dir;
}

export async function fileAt(
  dir: string,
  commit: string,
  path: string,
): Promise<string> {
  return git(dir, ['show', `${commit}:${path}`]);
}

/** The reference change as a patch, without the files the grader adds itself. */
export async function referencePatch(
  dir: string,
  base: string,
  commit: string,
  exclude: string[],
): Promise<string> {
  return git(dir, [
    'diff',
    '--binary',
    base,
    commit,
    '--',
    '.',
    ...exclude.map(p => `:(exclude)${p}`),
  ]);
}

/** Writes the tree of `commit` as a tar archive to `file`. */
export async function archive(
  dir: string,
  commit: string,
  file: string,
): Promise<void> {
  await git(dir, ['archive', '--format=tar', '-o', file, commit]);
}
