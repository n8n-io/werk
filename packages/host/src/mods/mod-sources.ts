import {execFile} from 'node:child_process';
import {mkdtemp, readdir, rm, stat} from 'node:fs/promises';
import {devNull, tmpdir} from 'node:os';
import {basename, isAbsolute, join} from 'node:path';
import {promisify} from 'node:util';

import type {ModFollows} from '@n8n-werk/protocol/host-api/mods';

const run = promisify(execFile);
const GIT_TIMEOUT_MS = 120_000;
const COMMIT = /^[0-9a-f]{40}$/;
const RELEASE = /^v?(\d+)\.(\d+)\.(\d+)$/;
/** Never starts with a dash, so git can't take it for an option. */
const REF = /^(?!.*\.\.)[A-Za-z0-9_][\w./+-]*$/;

/** A repository someone wrote or pasted, before anything was asked of it. */
export interface ModSource {
  /** Where to get it, in the order to try. */
  urls: string[];
  /** What people call it: "owner/repo". */
  name: string;
  /** The tag, branch or commit after an "@". */
  ref?: string;
  /** What follows "/tree/" in a link from GitHub: a branch, tag or commit, then maybe a folder. */
  tree?: string;
  /** The folder in the repository to look in. */
  path?: string;
}

/** One exact commit of a repository, and how it was chosen. */
export interface ResolvedModSource {
  url: string;
  name: string;
  path?: string;
  follows: ModFollows;
  /** The branch, tag or commit. Of `releases`, the tag it is at now. */
  ref: string;
  commit: string;
  /** What to ask the server for. */
  fetch: string;
  /** Whether `ref` is what the user wrote. Without it, a repository's first release is followed once there is one. */
  chosen: boolean;
}

/** Reads `owner/repo`, a link to a repository or to a folder in it, or a git address, each with `@ref` or without. */
export function parseModSource(raw: string): ModSource {
  const text = raw.trim().replace(/^(git|github):(?!\/\/)/, '');
  if (!text) throw new Error('Enter a repository, such as owner/repo.');

  const withRef = (ref: string | undefined): {ref?: string} => {
    if (ref === undefined) return {};
    if (!REF.test(ref))
      throw new Error(`"${ref}" is no tag, branch or commit.`);

    return {ref};
  };

  const short = /^([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?(?:@(.*))?$/.exec(text);

  if (short && !text.startsWith('.') && !text.startsWith('-')) {
    const name = `${short[1]}/${short[2]}`;

    return {...onGitHub(name), ...withRef(short[3])};
  }

  if (isAbsolute(text) || text.startsWith('file://')) {
    const clean = text.replace(/[\\/]+$/, '');

    return {urls: [clean], name: basename(clean).replace(/\.git$/, '')};
  }

  const scp = /^(\w[\w.-]*@\w[\w.-]*):([^@]+?)(?:@(.*))?$/.exec(text);

  if (scp && !text.includes('://'))
    return {
      urls: [`${scp[1]}:${scp[2]}`],
      name: nameOf(scp[2]!),
      ...withRef(scp[3]),
    };

  let url: URL;

  try {
    url = new URL(text);
  } catch {
    throw new Error(
      'Enter a repository as owner/repo, or paste its https or ssh address.',
    );
  }

  if (!['https:', 'http:', 'ssh:'].includes(url.protocol))
    throw new Error('Only https and ssh addresses of repositories work.');

  // Where it's kept and shown, so never with a secret in it.
  if (url.password || (url.username && url.protocol !== 'ssh:'))
    throw new Error(
      'Leave the name and token out of the address. Git uses the sign-in it has on this computer.',
    );

  const [path = '', ref] = splitOnce(decodeURIComponent(url.pathname), '@');
  const parts = path.split('/').filter(Boolean);
  if (parts.length < 2)
    throw new Error('The address needs an owner and a repository.');

  if (url.hostname === 'github.com' && url.protocol !== 'ssh:') {
    const [owner, repo, kind, ...rest] = parts;
    const tree = kind === 'tree' ? rest.join('/') : undefined;

    return {
      ...onGitHub(`${owner}/${repo!.replace(/\.git$/, '')}`),
      ...withRef(ref),
      ...(tree ? {tree} : {}),
    };
  }

  const user = url.username ? `${url.username}@` : '';

  return {
    urls: [`${url.protocol}//${user}${url.host}/${parts.join('/')}`],
    name: nameOf(parts.join('/')),
    ...withRef(ref),
  };
}

const onGitHub = (name: string): Pick<ModSource, 'urls' | 'name'> => ({
  // A private one opens with whichever sign-in git has.
  urls: [`https://github.com/${name}.git`, `git@github.com:${name}.git`],
  name,
});

const nameOf = (path: string): string =>
  path
    .replace(/\.git$/, '')
    .split('/')
    .filter(Boolean)
    .slice(-2)
    .join('/');

function splitOnce(text: string, by: string): [string, string?] {
  const at = text.indexOf(by);

  return at < 0 ? [text] : [text.slice(0, at), text.slice(at + 1)];
}

/** How people are told where a mod is at: "v1.2.0", or "main at 1a2b3c4". */
export const whereAt = (
  source: Pick<ResolvedModSource, 'follows' | 'ref' | 'commit'>,
): string => {
  const commit = source.commit.slice(0, 7);
  if (source.follows === 'releases') return source.ref;
  if (source.follows === 'branch') return `${source.ref} at ${commit}`;

  return source.ref === source.commit ? commit : source.ref;
};

/** Names a repository however it's reached, as the same one can be opened over https and ssh. */
export const repositoryKey = (url: string): string =>
  url
    .replace(/^(https?|ssh):\/\//, '')
    .replace(/^[\w.-]+@/, '')
    .replace(/^([\w.-]+):(?!\d+\/)/, '$1/')
    .replace(/\.git$/, '')
    .toLowerCase();

/** A page to read the repository on, for those on GitHub. */
export function webPageOf(
  source: Pick<ResolvedModSource, 'url' | 'name' | 'commit' | 'path'>,
): string | undefined {
  if (!/^(https:\/\/|git@)github\.com[/:]/.test(source.url)) return undefined;
  const folder = source.path ? `/${source.path}` : '';

  return encodeURI(
    `https://github.com/${source.name}/tree/${source.commit}${folder}`,
  );
}

/** Finds the commit a source means now. Only asks the server; nothing is downloaded. */
export async function resolveModSource(
  source: ModSource,
): Promise<ResolvedModSource> {
  const {url, refs, head} = await listRefs(source);
  const base = {url, name: source.name};
  const path = source.path ? {path: source.path} : {};

  if (source.tree) {
    const parts = source.tree.split('/');

    // A branch's name can hold slashes, so the longest that exists is it and the rest is the folder.
    for (let n = parts.length; n > 0; n--) {
      const found = pick(refs, parts.slice(0, n).join('/'), source.name);
      const folder = parts.slice(n).join('/');
      if (found)
        return {
          ...base,
          ...found,
          chosen: true,
          ...(folder ? {path: folder} : {}),
        };
    }

    throw new Error(`${source.name} has no branch or tag for that link.`);
  }

  if (source.ref) {
    const found = pick(refs, source.ref, source.name);
    if (found) return {...base, ...path, ...found, chosen: true};

    throw new Error(
      `${source.name} has no tag, branch or full commit "${source.ref}".`,
    );
  }

  const release = newestRelease(refs);

  if (release)
    return {
      ...base,
      ...path,
      follows: 'releases',
      ref: release,
      commit: refs.get(`refs/tags/${release}`)!,
      fetch: `refs/tags/${release}`,
      chosen: false,
    };

  const branch = head && refs.get(`refs/heads/${head}`);
  if (!branch) throw new Error(`${source.name} is empty.`);

  return {
    ...base,
    ...path,
    follows: 'branch',
    ref: head,
    commit: branch,
    fetch: `refs/heads/${head}`,
    chosen: false,
  };
}

/** The same source again, as an installed mod remembers it. */
export const asModSource = (
  from: Pick<ResolvedModSource, 'url' | 'name' | 'path' | 'ref' | 'chosen'>,
): ModSource => ({
  urls: [from.url],
  name: from.name,
  ...(from.path ? {path: from.path} : {}),
  ...(from.chosen ? {ref: from.ref} : {}),
});

function pick(
  refs: ReadonlyMap<string, string>,
  ref: string,
  name: string,
): Pick<ResolvedModSource, 'follows' | 'ref' | 'commit' | 'fetch'> | null {
  if (COMMIT.test(ref)) return {follows: 'fixed', ref, commit: ref, fetch: ref};
  const tag = refs.get(`refs/tags/${ref}`);
  const branch = refs.get(`refs/heads/${ref}`);

  if (tag && branch)
    throw new Error(
      `${name} has both a tag and a branch named "${ref}". Use the full commit.`,
    );

  if (tag)
    return {follows: 'fixed', ref, commit: tag, fetch: `refs/tags/${ref}`};

  return branch
    ? {follows: 'branch', ref, commit: branch, fetch: `refs/heads/${ref}`}
    : null;
}

function newestRelease(refs: ReadonlyMap<string, string>): string | undefined {
  return [...refs.keys()]
    .filter(ref => ref.startsWith('refs/tags/'))
    .map(ref => ref.slice('refs/tags/'.length))
    .filter(tag => RELEASE.test(tag))
    .sort(compareVersions)
    .at(-1);
}

/** Which of two versions such as 1.2.0 is newer. Anything after the third number doesn't count. */
export function compareVersions(a: string, b: string): number {
  const numbers = (version: string): number[] =>
    (/(\d+)\.(\d+)\.(\d+)/.exec(version) ?? []).slice(1).map(Number);

  const [left, right] = [numbers(a), numbers(b)];

  for (let i = 0; i < 3; i++) {
    const difference = (left[i] ?? 0) - (right[i] ?? 0);
    if (difference !== 0) return difference;
  }

  return 0;
}

async function listRefs(source: ModSource): Promise<{
  url: string;
  /** The commit of each, also of a tag with a message of its own. */
  refs: Map<string, string>;
  head?: string;
}> {
  let failure: unknown;

  for (const url of source.urls) {
    try {
      const out = await git([
        'ls-remote',
        '--symref',
        '--',
        url,
        'HEAD',
        'refs/heads/*',
        'refs/tags/*',
      ]);

      const refs = new Map<string, string>();
      let head: string | undefined;

      for (const line of out.split('\n')) {
        const symbolic = /^ref: refs\/heads\/(.+)\tHEAD$/.exec(line);
        if (symbolic) head = symbolic[1];
        const [sha, ref] = line.split('\t');
        // The peeled line of a tag comes after its own, and names the commit.
        if (sha && ref && COMMIT.test(sha))
          refs.set(ref.replace(/\^\{\}$/, ''), sha);
      }

      return {url, refs, ...(head ? {head} : {})};
    } catch (err) {
      failure ??= err;
    }
  }

  throw new Error(whyNot(source.name, failure));
}

/** Git's own words are for its authors, except where nothing better is known. */
function whyNot(name: string, err: unknown): string {
  const {code, killed, stderr} = err as {
    code?: unknown;
    killed?: boolean;
    stderr?: string;
  };

  const said = stderr?.trim() ?? '';
  if (code === 'ENOENT') return 'Git isn’t installed on this computer.';
  if (killed) return `${name} took too long to answer. Try again.`;

  if (/could not resolve host|unable to access|network is/i.test(said))
    return `Can’t reach ${name}. Check your internet connection.`;

  if (
    /not found|does not exist|could not read|permission denied|authentication|access denied|terminal prompts/i.test(
      said,
    )
  )
    return `Can’t open ${name}. Check the name. If it’s private, git on this computer needs to be signed in, for example with “gh auth login”.`;

  return `Can’t read ${name}: ${said.split('\n')[0] || String(err)}`;
}

/** The most a repository's mods may hold together, as in a `.werkmod` file. */
const MAX_MODS = 100;
const MAX_FILES = 2_500;
const MAX_BYTES = 25 * 1024 * 1024;

/** The most to download for them, as the rest of the repository comes along. */
const MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024;
const LOOK_MS = 500;

const tooLarge = (name: string): Error =>
  new Error(
    `${name} is too large: at most ${MAX_MODS} mods, ${MAX_FILES} files and 25 MB together. Paste the link to one mod's folder in it.`,
  );

/** Downloads one commit, and stops when it turns out larger than any repository of mods should be. */
async function download(source: ResolvedModSource, to: string): Promise<void> {
  const stop = new AbortController();
  const packs = join(to, '.git', 'objects', 'pack');

  const look = setInterval(() => {
    void readdir(packs)
      .then(names => Promise.all(names.map(name => stat(join(packs, name)))))
      .then(files => {
        if (
          files.reduce((sum, file) => sum + file.size, 0) > MAX_DOWNLOAD_BYTES
        )
          stop.abort();
      })
      // Nothing is there yet, or git just renamed it.
      .catch(() => undefined);
  }, LOOK_MS);

  try {
    await git(['init', '-q', '--template=', to]);
    await git(
      [
        // Always one pack, never many files of its own, so that what came in can be measured.
        '-c',
        'fetch.unpackLimit=1',
        'fetch',
        '-q',
        '--depth',
        '1',
        '--no-tags',
        '--',
        source.url,
        source.fetch,
      ],
      to,
      stop.signal,
    );
  } catch (err) {
    throw new Error(
      stop.signal.aborted
        ? `${source.name} is too large to download for a mod.`
        : whyNot(source.name, err),
      {cause: err},
    );
  } finally {
    clearInterval(look);
  }
}

/**
 * Gets the mods in one commit into a folder that is gone once `read` is done, which gets that folder and the mods'
 * folders in it. Nothing in it is run.
 */
export async function withModSource<T>(
  source: ResolvedModSource,
  read: (root: string, folders: string[]) => T | Promise<T>,
): Promise<T> {
  const made = await mkdtemp(join(tmpdir(), 'n8n-werk-mod-source-'));

  try {
    await download(source, made);

    const got = (
      await git(['rev-parse', '--verify', 'FETCH_HEAD^{commit}'], made)
    ).trim();

    if (got !== source.commit)
      throw new Error(`${source.name} just changed. Try again.`);

    const files = (await git(['ls-tree', '-r', '-l', '-z', 'FETCH_HEAD'], made))
      .split('\0')
      .flatMap(line => {
        const entry = /^\d+ blob \S+ +(\d+)\t([\s\S]+)$/.exec(line);

        return entry ? [{size: Number(entry[1]), path: entry[2]!}] : [];
      });

    const paths = files.map(file => file.path);
    const folders = findModFolders(paths, source.path);
    if (folders.length > MAX_MODS) throw tooLarge(source.name);

    const wanted = files.filter(({path}) =>
      folders.some(folder => !folder || path.startsWith(`${folder}/`)),
    );

    if (
      wanted.length > MAX_FILES ||
      wanted.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES
    )
      throw tooLarge(source.name);

    // Only the mods, however much else there is.
    if (folders.length > 0)
      await git(
        [
          // The same bytes on every system, no links out of the folder, and none of the user's hooks.
          '-c',
          'core.autocrlf=false',
          '-c',
          'core.symlinks=false',
          '-c',
          `core.hooksPath=${devNull}`,
          'checkout',
          '-q',
          'FETCH_HEAD',
          '--',
          ...folders.map(folder => `:(top,literal)${folder}`),
        ],
        made,
      );

    return await read(made, folders);
  } finally {
    await rm(made, {recursive: true, force: true, maxRetries: 3}).catch(
      () => undefined,
    );
  }
}

/** The folders of a repository that hold a mod, from the paths of its files: `path` alone, or those in it and in `mods/`. */
export function findModFolders(paths: readonly string[], path = ''): string[] {
  const start = path.split('/').filter(Boolean).join('/');
  const within = start ? `${start}/` : '';
  if (paths.includes(`${within}mod.json`)) return [start];

  return paths
    .filter(file => file.startsWith(within) && file.endsWith('/mod.json'))
    .map(file => file.slice(0, -'/mod.json'.length))
    .filter(folder => {
      const inside = folder.slice(within.length);

      return !inside.startsWith('.') && /^(mods\/)?[^/.][^/]*$/.test(inside);
    })
    .sort();
}

/** Makes a folder a repository, for its author to commit to. */
export async function startRepository(folder: string): Promise<void> {
  await git(['init', '-q', '-b', 'main', folder]);
}

async function git(
  args: string[],
  cwd?: string,
  signal?: AbortSignal,
): Promise<string> {
  const {stdout} = await run('git', args, {
    ...(cwd ? {cwd} : {}),
    ...(signal ? {signal} : {}),
    timeout: GIT_TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    windowsHide: true,
    // Nobody is there to answer a question, so it fails instead.
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GCM_INTERACTIVE: 'never',
      LC_ALL: 'C',
    },
  });

  return stdout;
}
