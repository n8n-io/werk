import {existsSync, readFileSync} from 'node:fs';
import {join, relative} from 'node:path';
import {setImmediate as nextTurn} from 'node:timers/promises';

import type {CoreEvent} from '@n8n-werk/protocol';
import type {
  PostPrReviewInput,
  SharedChoice,
} from '@n8n-werk/protocol/host-api/inputs';
import type {
  AgentStaging,
  BranchLog,
  BranchPr,
  ChangeStage,
  DiffScope,
  FileDiff,
  GitState,
  PostPrReviewResult,
  SharedFile,
  StagedChange,
  UnstagedChange,
} from '@n8n-werk/protocol/host-api/types';

import {locateFile} from '../../locate-file';
import {mapLimit} from '../../map-limit';
import {
  branchPr,
  lookUpBranchPr,
  postPullRequestReview,
  prMatchesCheckout,
} from '../branch-pr';
import {
  currentBranch,
  defaultBranch as rawDefaultBranch,
  git,
  hasUpstream,
  isRepo as rawIsRepo,
  localRepos,
} from '../git';
import type {GitLocks} from '../git-locks';
import {
  type LineCounts,
  LOG_FORMAT,
  lineCounts,
  parseLog,
  parseNumstat,
} from '../parse';
import {byRefs} from '../ref-cache';
import {
  branchFiles,
  branchLines,
  commitFiles,
  commitStagedIn,
  discardFiles,
  discardUnstaged,
  forkAndHead,
  headAndIndex,
  headTexts,
  indexedFiles,
  mergeBase,
  type OtherThread,
  otherStaged,
  othersOnly,
  ownFileText,
  plan,
  porcelainNames,
  sharedFiles,
  stage,
  stageFiles,
  textNumstat,
  unstageFiles,
  workingFiles,
} from '../thread-commit';
import {asError, DIFF_CONCURRENCY, type ThreadGit} from './thread-git';

export interface Folder {
  name: string;
  path: string;
}

/** What a local thread's git needs to know about the thread, read when it's needed. A checkout no thread works in yet is one with no events. */
export interface LocalThread {
  /** The project folders the thread works in. */
  folders: Folder[];
  /** The thread's events so far, to tell its edits from other threads'. */
  events: () => readonly CoreEvent[] | Promise<readonly CoreEvent[]>;
  /** The other threads working in the same checkout. */
  others: () => OtherThread[] | Promise<OtherThread[]>;
  /** Serializes git work that writes to a repository. */
  locks: Pick<GitLocks, 'repo'>;
}

/**
 * A local thread's git, in a checkout other threads may be working in too: their changes to the same files are told
 * apart where they can be, and left alone where they can't.
 */
export class LocalThreadGit implements ThreadGit {
  constructor(private readonly thread: LocalThread) {}

  private get folders(): Folder[] {
    return this.thread.folders;
  }

  /**
   * Where the thread's files stand in git. A file whose changes are all another thread's now, after this thread's part
   * of it was committed, isn't the thread's to commit any more, so it isn't listed.
   */
  async state(paths: string[]): Promise<GitState> {
    const state = await gitState(this.folders, paths);
    const theirs = await othersOnly(
      this.folders,
      state.uncommittedPaths,
      await this.thread.events(),
      this.thread.others,
    );

    if (theirs.size === 0) return state;

    return {
      ...state,
      uncommitted: state.uncommitted - theirs.size,
      uncommittedPaths: state.uncommittedPaths.filter(p => !theirs.has(p)),
    };
  }

  async commit(
    paths: string[],
    message: string,
    choice: SharedChoice,
  ): Promise<GitState> {
    const byRoot = plan(
      this.folders,
      paths,
      await this.sharedDetail(paths),
      choice,
    );

    let committed = false;

    for (const [root, files] of byRoot) {
      if (!(await isRepo(root))) continue;
      if (
        await this.thread.locks.repo(root, () =>
          commitFiles(root, files, message),
        )
      )
        committed = true;
    }

    if (!committed) throw new Error('There is nothing to commit.');

    return this.state(paths);
  }

  async shared(paths: string[]): Promise<SharedFile[]> {
    return (await this.sharedDetail(paths)).map(
      ({path, threads, separable}) => ({path, threads, separable}),
    );
  }

  async stage(
    paths: string[],
    choice: SharedChoice,
    others: 'include' | 'unstage' | undefined,
  ): Promise<AgentStaging> {
    const byRoot = plan(
      this.folders,
      paths,
      await this.sharedDetail(paths),
      choice,
    );

    const repos: [string, Parameters<typeof stageFiles>[1]][] = [];
    for (const [root, files] of byRoot)
      if (await isRepo(root)) repos.push([root, files]);

    // Ask before anything is staged, so going back leaves the index as it was.
    if (!others) {
      const extra = (
        await Promise.all(
          repos.map(([root, files]) => otherStaged(root, files)),
        )
      ).flat();

      if (extra.length) return {staged: [], otherStaged: [...new Set(extra)]};
    }

    const staged: string[] = [];

    for (const [root, files] of repos) {
      staged.push(
        ...(await this.thread.locks.repo(root, () =>
          stageFiles(root, files, others),
        )),
      );
    }

    if (staged.length === 0) throw new Error('There is nothing to commit.');

    return {staged, otherStaged: []};
  }

  async push(paths: string[]): Promise<GitState> {
    let first = true;

    for (const f of this.folders) {
      if (!(await isRepo(f.path))) continue;
      // The first repository's branch is the one the panel shows, as in `branchLog`.
      const shown = first;
      first = false;

      if (await tracksOwnName(f.path)) {
        if ((await unpushed(f.path)) > 0) await git(f.path, ['push']);
      } else {
        // A branch cut from origin/main tracks main: a plain push would fail, or send it to main, so it gets its own.
        // The shown branch is published even when its commits are all on the remote already, as on a new branch off
        // main; another repository's only when it has commits to push.
        const publish = shown && !!(await currentBranch(f.path));
        if (!publish && (await unpushed(f.path)) === 0) continue;
        const remote = (await git(f.path, ['remote'])).split('\n')[0]?.trim();
        if (!remote) throw new Error(`${f.name} has no remote to push to.`);
        await git(f.path, ['push', '-u', remote, 'HEAD']);
      }
    }

    return this.state(paths);
  }

  async pull(paths: string[]): Promise<GitState> {
    for (const f of this.folders) {
      if (!(await isRepo(f.path)) || !(await hasUpstream(f.path))) continue;

      // The user's own merge or rebase, maybe with conflicts resolved by hand: aborting it below would lose that work.
      if (await localRepos.integrationInProgress(f.path))
        throw new Error(
          `${f.name} is in the middle of a merge or rebase. Finish or abort it first.`,
        );
      const ahead = await git(f.path, ['rev-list', '--count', '@{u}..HEAD']);

      if (Number(ahead.trim()) === 0) {
        await git(f.path, ['pull', '--ff-only']);
        continue;
      }

      // Unpushed commits can't be fast-forwarded. The user's own git settings decide how to combine them; without
      // any, replay them on top of the remote's. Either way, a conflict leaves everything as it was.
      const branch = (await git(f.path, ['branch', '--show-current'])).trim();
      const keys = await git(f.path, [
        'config',
        '--name-only',
        '--get-regexp',
        '^(pull|branch)\\.',
      ]).then(
        out => out.split('\n'),
        (): string[] => [], // None set.
      );

      const configured = [
        'pull.rebase',
        'pull.ff',
        `branch.${branch}.rebase`,
      ].some(k => keys.includes(k));

      try {
        await git(f.path, [
          'pull',
          '--no-edit',
          ...(configured ? [] : ['--rebase']),
        ]);
      } catch (err) {
        // Nothing was in progress before, so one now is this pull's. None started, e.g. uncommitted changes or
        // pull.ff=only: git's own message says why.
        const started = await localRepos.integrationInProgress(f.path);
        if (!started) throw err;
        await localRepos.abortIntegration(f.path, started);
        throw new Error(
          `Your commits in ${f.name} conflict with the remote's. Nothing was changed; pull in a terminal to resolve it.`,
        );
      }
    }

    return this.state(paths);
  }

  async discard(paths: string[], stage?: 'unstaged'): Promise<string[]> {
    // Discarding a file other threads changed too would lose their work.
    const skipped = (await this.sharedDetail(paths)).map(s => s.path);
    const rest = paths.filter(p => !skipped.includes(p));

    for (const [root, files] of plan(this.folders, rest, [], 'all')) {
      // Outside git there is nothing to go back to.
      if (!(await isRepo(root))) {
        skipped.push(...files.map(f => f.path));
        continue;
      }

      const changed = await changedFiles(root);
      const rels = files.map(f => f.rel).filter(rel => changed?.has(rel));
      if (rels.length)
        await this.thread.locks.repo(root, () =>
          (stage === 'unstaged' ? discardUnstaged : discardFiles)(root, rels),
        );
    }

    return skipped;
  }

  async branchLog(base?: string): Promise<BranchLog | null> {
    // shortcut: only the first repository's branch; a thread over several repositories shows one.
    for (const f of this.folders)
      if (await isRepo(f.path))
        return branchLog(
          f.path,
          base,
          this.folders.length > 1 ? `${f.name}/` : '',
        );

    return null;
  }

  async branchPr(): Promise<BranchPr | null> {
    for (const f of this.folders) {
      if (!(await isRepo(f.path))) continue;
      const [branch, base, head] = await Promise.all([
        currentBranch(f.path),
        defaultBranch(f.path),
        localRepos.headInfo(f.path),
      ]);

      // The default branch is what pull requests go into, not where one comes from.
      if (!branch || branch === base) return null;
      const pr = await branchPr(f.path, branch);

      return pr &&
        prMatchesCheckout(pr, {
          headSha: head?.sha,
          headCommitAt: head?.commitAt,
        })
        ? pr
        : null;
    }

    return null;
  }

  async postPrReview(input: PostPrReviewInput): Promise<PostPrReviewResult> {
    for (const f of this.folders) {
      if (await isRepo(f.path)) {
        return postPullRequestReview(f.path, input);
      }
    }

    throw new Error('No git repository found for this thread.');
  }

  staged(paths: string[]): Promise<StagedChange[]> {
    return this.repoFiles(paths, indexedFiles);
  }

  unstaged(paths: string[]): Promise<UnstagedChange[]> {
    return this.repoFiles(paths, workingFiles);
  }

  async stagePaths(paths: string[]): Promise<void> {
    for (const [root, rels] of this.byRoot(paths))
      await this.thread.locks.repo(root, () =>
        stage(
          root,
          rels.map(rel => ({path: rel, rel, content: null})),
        ),
      );
  }

  async unstagePaths(paths: string[]): Promise<void> {
    for (const [root, rels] of this.byRoot(paths))
      await this.thread.locks.repo(root, () => unstageFiles(root, rels));
  }

  async commitStaged(message: string): Promise<void> {
    let committed = false;

    for (const f of this.folders) {
      if (!(await isRepo(f.path))) continue;
      if ((await indexedFiles(f.path)).length === 0) continue;
      await this.thread.locks.repo(f.path, () =>
        commitStagedIn(f.path, message),
      );

      committed = true;
    }

    if (!committed) throw new Error('Nothing is staged to commit.');
  }

  async diff(
    path: string,
    stage?: ChangeStage,
    base?: string,
  ): Promise<FileDiff> {
    if (stage) return this.stageDiff(path, stage, base);

    return this.fileDiff(
      path,
      this.thread.others,
      await atHead(this.folders, [path]),
    );
  }

  async diffs(
    paths: string[],
    scope?: DiffScope,
  ): Promise<(FileDiff | {error: string})[]> {
    if (scope?.stage === 'branch') {
      return mapLimit(paths, DIFF_CONCURRENCY, async path => {
        await nextTurn();

        return this.stageDiff(path, 'branch', scope.base).catch(asError);
      });
    }

    const head = await atHead(this.folders, paths);
    let others: Promise<OtherThread[]> | undefined;
    const lazyOthers = () => (others ??= Promise.resolve(this.thread.others()));

    // A few at a time: a file other threads edited too runs git on its own to count its lines.
    return mapLimit(paths, DIFF_CONCURRENCY, async path => {
      // A turn of the event loop per file: git has answered already, so nothing else would let the host, which
      // shares Electron's main process, answer anyone else during thousands of files.
      await nextTurn();

      return this.fileDiff(path, lazyOthers, head).catch(asError);
    });
  }

  /**
   * The checkout's staged change to a file (HEAD to the index), the rest of it (the index to disk), or what the branch
   * committed to it since it left `base`, as git shows them.
   */
  private async stageDiff(
    path: string,
    stage: ChangeStage,
    base?: string,
  ): Promise<FileDiff> {
    const file = locateFile(this.folders, path);
    if (!file) throw new Error(`${path} is outside the project's folders.`);
    let original: string;
    let modified: string;

    if (stage === 'branch') {
      if (!base) throw new Error('A branch diff needs a base.');
      [original, modified] = await forkAndHead(file.root, file.absolute, base);
    } else {
      const [head, index] = await headAndIndex(file.root, file.absolute);
      const onDisk = () =>
        existsSync(file.absolute) ? readFileSync(file.absolute, 'utf8') : '';

      [original, modified] =
        stage === 'staged' ? [head, index] : [index, onDisk()];
    }

    return {original, modified, ...(await textNumstat(original, modified))};
  }

  /** The files each folder's repository should stage or unstage, relative to the folder. */
  private byRoot(paths: string[]): Map<string, string[]> {
    const byRoot = new Map<string, string[]>();

    for (const p of paths) {
      const file = locateFile(this.folders, p);
      if (!file) continue;
      const rel = relative(file.root, file.absolute).split('\\').join('/');
      byRoot.set(file.root, [...(byRoot.get(file.root) ?? []), rel]);
    }

    return byRoot;
  }

  /** What `list` finds in each repository, named the way the thread names its own files (`paths`). */
  private async repoFiles<T extends {rel: string}>(
    paths: string[],
    list: (root: string) => Promise<T[]>,
  ): Promise<(Omit<T, 'rel'> & {path: string})[]> {
    const folders = this.folders;
    const named = new Map(
      paths.flatMap(p => {
        const file = locateFile(folders, p);

        return file ? [[file.absolute, p] as const] : [];
      }),
    );

    const out: (Omit<T, 'rel'> & {path: string})[] = [];

    for (const f of folders) {
      if (!(await isRepo(f.path))) continue;

      for (const {rel, ...file} of await list(f.path)) {
        const absolute = join(f.path, rel);
        const prefix = folders.length > 1 ? `${f.name}/` : '';
        out.push({path: named.get(absolute) ?? prefix + rel, ...file});
      }
    }

    return out;
  }

  /** The thread's files that other threads working in the same checkout changed too. */
  private async sharedDetail(paths: string[]) {
    const [events, others] = await Promise.all([
      this.thread.events(),
      this.thread.others(),
    ]);

    return sharedFiles(this.folders, paths, events, others);
  }

  /** A file's diff against HEAD; when other threads changed it too, only this thread's part, if it can be told apart. */
  private async fileDiff(
    path: string,
    others: () => OtherThread[] | Promise<OtherThread[]>,
    head: AtHead,
  ): Promise<FileDiff> {
    const file = locateFile(this.folders, path);
    if (!file) throw new Error(`${path} is outside the project's folders.`);
    const modified = existsSync(file.absolute)
      ? readFileSync(file.absolute, 'utf8')
      : '';

    // "" when git doesn't know the file.
    const original = head.texts.get(file.absolute) ?? '';

    if (modified !== '') {
      const [events, otherList] = await Promise.all([
        this.thread.events(),
        others(),
      ]);

      const own = ownFileText(
        this.folders,
        file.absolute,
        original,
        events,
        otherList,
      );

      if (own !== null && own !== modified) {
        return {
          original,
          modified: own,
          ...(await textNumstat(original, own)),
          othersExcluded: true,
        };
      }
    }

    return {
      original,
      modified,
      ...lineCounts(original, modified, head.counts.get(file.absolute)),
    };
  }
}

const isRepo = (root: string) => byRefs(root, 'isRepo', () => rawIsRepo(root));

const defaultBranch = (root: string) =>
  byRefs(root, 'defaultBranch', () => rawDefaultBranch(root));

/** How many commits the log shows. */
const LOG_LIMIT = 50;

/** The log never waits longer than this for GitHub: past it, the default branch is the base until the answer is cached. */
const PR_BASE_WAIT_MS = 1_500;

/**
 * The branch an open pull request from the checked-out branch targets, as `gh` last told (asked at most once a minute
 * per branch, see `lookUpBranchPr`). Undefined when there is none or it can't be told: no `gh`, offline, slow, no PR.
 */
async function prBaseName(root: string): Promise<string | undefined> {
  try {
    const branch = await currentBranch(root);
    if (!branch) return undefined;

    const pr = await Promise.race([
      lookUpBranchPr(root, branch),
      new Promise<undefined>(done =>
        setTimeout(done, PR_BASE_WAIT_MS, undefined).unref(),
      ),
    ]);

    return pr && (pr.state === 'open' || pr.state === 'draft')
      ? pr.baseRefName
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The branch checked out in `root`, against a base, and its latest commits. The base is, in order: `baseOverride`, the
 * branch the checked-out branch's open pull request targets, then the default branch, in each case as the remote has it
 * when it can.
 */
async function branchLog(
  root: string,
  baseOverride: string | undefined,
  /** Put before each file's path, naming the folder when the thread has several. */
  prefix: string,
): Promise<BranchLog> {
  // Not a git ref, so it's not part of the ref stamp below: it is in the cache key instead.
  const prBase =
    baseOverride === undefined ? await prBaseName(root) : undefined;

  // Everything except `branchLines` depends only on git refs, not working-tree edits. Caching it by ref stamp skips
  // ~11 git spawns whenever a build or edit touches files without moving HEAD or any branch.
  const refPart = await byRefs(
    root,
    `branchLog:${baseOverride ?? ''}:${prBase ?? ''}`,
    async () => {
      const [branch, defaultB] = await Promise.all([
        currentBranch(root),
        defaultBranch(root),
      ]);

      const remote = defaultB && `origin/${defaultB}`;
      const autoBase =
        remote && (await localRepos.remoteBranchExists(root, remote))
          ? remote
          : defaultB;

      const prRemote = prBase && `origin/${prBase}`;

      // A pull request's target that this checkout doesn't have (not fetched yet) falls back to the default branch.
      const prRef =
        prRemote && (await localRepos.remoteBranchExists(root, prRemote))
          ? prRemote
          : undefined;

      const base = baseOverride ?? prRef ?? autoBase;
      const fork = base ? await mergeBase(root, base) : '';

      // Labels only the branch and the base: `%D` would read every ref, and tools add thousands (1.5s on a large repo).
      // Before the first commit there's nothing to log.
      const [{ahead, behind}, tips, out, hasUp, upstreamCounts, files] =
        await Promise.all([
          base
            ? localRepos.aheadBehind(root, base, 'HEAD')
            : {ahead: 0, behind: 0},
          git(root, ['rev-parse', 'HEAD', ...(base ? [base] : [])]).catch(
            () => '',
          ),
          git(root, ['log', `-n${LOG_LIMIT}`, LOG_FORMAT]).catch(() => ''),
          hasUpstream(root),
          localRepos.aheadBehind(root, '@{u}', 'HEAD').catch(() => null),
          base ? branchFiles(root, base, fork) : [],
        ]);

      const [head, baseTip] = tips.split('\n');

      const commits = parseLog(out).map(c => {
        const refs = [
          c.hash === head && branch,
          c.hash === baseTip && base !== branch && base,
        ];

        return {...c, refs: refs.filter(r => typeof r === 'string')};
      });

      return {
        branch,
        base,
        defaultBranch: defaultB,
        ahead,
        behind,
        upstream: hasUp ? upstreamCounts : null,
        fork,
        files,
        commits,
      };
    },
  );

  const lines = refPart.base
    ? await branchLines(root, refPart.base, refPart.fork)
    : null;

  return {
    branch: refPart.branch,
    base: refPart.base,
    defaultBranch: refPart.defaultBranch,
    ahead: refPart.ahead,
    behind: refPart.behind,
    upstream: refPart.upstream,
    lines,
    files: refPart.files.map(({rel, ...f}) => ({path: prefix + rel, ...f})),
    commits: refPart.commits,
  };
}

/** Whether the current branch tracks a remote branch of the same name. */
async function tracksOwnName(root: string): Promise<boolean> {
  const branch = await currentBranch(root);
  if (!branch || !(await hasUpstream(root))) return false;
  const merge = await git(root, ['config', '--get', `branch.${branch}.merge`]);

  return merge.trim() === `refs/heads/${branch}`;
}

/** Commits on HEAD its upstream lacks, or, without one, that no remote branch has. */
async function unpushed(root: string): Promise<number> {
  try {
    const range = (await hasUpstream(root))
      ? ['@{u}..HEAD']
      : ['HEAD', '--not', '--remotes'];

    return (
      Number((await git(root, ['rev-list', '--count', ...range])).trim()) || 0
    );
  } catch {
    return 0; // No commits yet.
  }
}

async function gitState(folders: Folder[], paths: string[]): Promise<GitState> {
  const located = paths.map(path => ({path, file: locateFile(folders, path)}));
  const roots = [
    ...new Set(located.flatMap(l => (l.file ? [l.file.root] : []))),
  ];

  const repos = new Map<string, boolean>();
  // One `git status` per folder, not per file: a thread can touch hundreds of files.
  const dirty = new Map<string, Set<string> | null>();

  await Promise.all(
    roots.map(async root => {
      repos.set(root, await isRepo(root));
      if (repos.get(root)) dirty.set(root, await changedFiles(root));
    }),
  );

  const uncommittedPaths = located
    .filter(({file}) => {
      if (!file) return false;
      // Outside git there is no commit to compare with, so the change stays listed.
      if (!repos.get(file.root)) return true;
      const changed = dirty.get(file.root);
      // When status failed, keep the file listed rather than hide a change.
      if (!changed) return true;

      return changed.has(
        relative(file.root, file.absolute).split('\\').join('/'),
      );
    })
    .map(l => l.path);

  let uncommitted = 0;

  for (const p of uncommittedPaths) {
    const file = locateFile(folders, p);
    if (file && repos.get(file.root)) uncommitted++;
  }

  let ahead = 0;
  let canPush = false;
  let hasRemote = false;

  for (const f of folders) {
    if (!(await isRepo(f.path))) continue;
    const remote = Boolean(
      (await git(f.path, ['remote']).catch(() => '')).trim(),
    );

    hasRemote ||= remote;
    const n = await unpushed(f.path);
    if (n === 0) continue;
    ahead += n;
    if (remote) canPush = true;
  }

  return {uncommitted, uncommittedPaths, unpushed: ahead, canPush, hasRemote};
}

/**
 * Files with uncommitted changes under a folder, relative to it, untracked ones included; null when git fails. Renames
 * list both names.
 */
async function changedFiles(root: string): Promise<Set<string> | null> {
  try {
    const prefix = (await git(root, ['rev-parse', '--show-prefix'])).trim();
    // At the repository's top no pathspec is needed, and git uses its untracked cache only without one (see
    // Git.statusAll); below the top, status walks just that folder anyway.
    const out = await git(root, [
      ...(await localRepos.statusAll(root)),
      '--porcelain',
      '-z',
      ...(prefix ? ['--', '.'] : []),
    ]);

    const files = new Set<string>();

    for (const name of porcelainNames(out))
      if (name.startsWith(prefix)) files.add(name.slice(prefix.length));

    return files;
  } catch {
    return null;
  }
}

/** Files' text at HEAD and the lines changed since, by absolute path. */
interface AtHead {
  texts: Map<string, string>;
  counts: Map<string, LineCounts>;
}

/** Up to this many files, `git diff` names them; past it, it takes the whole folder, keeping the command line short. */
const NUMSTAT_NAMED = 100;

/**
 * The files' text at HEAD and their changed lines, with two git processes per folder: starting one blocks the host,
 * which shares Electron's main process, for a few milliseconds.
 */
async function atHead(folders: Folder[], paths: string[]): Promise<AtHead> {
  const files = paths.flatMap(path => locateFile(folders, path) ?? []);
  const roots = [...new Set(files.map(f => f.root))];
  const [texts, counts] = await Promise.all([
    headTexts(files),
    Promise.all(
      roots.map(root =>
        numstat(
          root,
          files
            .filter(f => f.root === root)
            .map(f => relative(root, f.absolute).split('\\').join('/')),
        ),
      ),
    ),
  ]);

  return {texts, counts: new Map(counts.flatMap(c => [...c]))};
}

/** Lines added and removed since HEAD in those of the files that changed, by absolute path; none outside git. */
async function numstat(
  root: string,
  rels: string[],
): Promise<Map<string, LineCounts>> {
  // Named when few: a reload of two files stays quick in a folder with thousands of other changes.
  const out = await git(root, [
    'diff',
    '--numstat',
    '--no-renames',
    '--relative',
    '-z',
    'HEAD',
    '--',
    ...(rels.length <= NUMSTAT_NAMED ? rels : ['.']),
  ]).catch(() => '');

  return new Map(
    [...parseNumstat(out)].map(([rel, counts]) => [join(root, rel), counts]),
  );
}
