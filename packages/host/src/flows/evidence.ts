import {createHash, randomUUID} from 'node:crypto';
import {readdir, readFile, stat} from 'node:fs/promises';
import {extname, join, relative} from 'node:path';

import type {CoreEvent} from '@n8n-werk/protocol';
import type {
  FlowAttempt,
  FlowEvidence,
  FlowItem,
} from '@n8n-werk/protocol/host-api/flows';
import {runDigest} from '@n8n-werk/protocol/host-api/run-digest';

import type {AppContext} from '../app-context';
import {threadPagesRoot} from '../canvas/preview-files';
import {defaultBranch} from '../git/git';
import {type GitHost, tryGit} from '../git/git-host';
import {pathspecs, SECRET_EXCLUDES} from '../git/snapshot';
import {workingTree} from '../threads/turns';
import {passedOn} from './engine';

const MAX_FILES = 200;
const MAX_PROOF = 100;
/** Bigger proof, a recording say, is told apart by its size and time instead of being read whole. */
const HASH_LIMIT = 5_000_000;
const TEXT = new Set(['.md', '.txt', '.log', '.json', '.csv', '.html']);

const sha = (data: string | Uint8Array) =>
  createHash('sha256').update(data).digest('hex').slice(0, 32);

interface Repo {
  key: string;
  dir: string;
  host: GitHost;
}

async function reposOf(ctx: AppContext, threadId: string): Promise<Repo[]> {
  const repos = await ctx.threadRepos(threadId);

  return Promise.all(
    repos.map(async ({key, dir, host}) => ({
      key,
      host,
      dir: (await tryGit(host, dir, ['rev-parse', '--show-toplevel'])) ?? dir,
    })),
  );
}

/**
 * What the working files are right now, committed or not, to tell whether they're still what was checked. Without git
 * there is nothing to go by but the thread: once another turn starts, they may be different.
 */
export async function filesNow(
  ctx: AppContext,
  threadId: string,
): Promise<string> {
  const repos = await reposOf(ctx, threadId);

  const trees = await Promise.all(
    repos.map(async ({key, dir, host}) => {
      const head = await tryGit(host, dir, [
        'rev-parse',
        '--verify',
        'HEAD^{commit}',
      ]);

      return head && {key, tree: await workingTree(dir, head, [], host)};
    }),
  );

  return stateOf(
    trees.filter(t => t !== null && t !== ''),
    repos.length,
    await ctx.threads.events(threadId),
  );
}

const stateOf = (
  trees: readonly {key: string; tree: string}[],
  repos: number,
  events: readonly CoreEvent[],
): string =>
  sha(
    JSON.stringify([
      trees.map(t => [t.key, t.tree]),
      trees.length < repos || trees.length === 0
        ? events.findLast(e => e.type === 'turn.started')?.seq
        : null,
    ]),
  );

/** The project folder Canvas puts this thread's pages (and proof) in, whether or not it is a git root. */
function proofRootOf(ctx: AppContext, threadId: string): string | undefined {
  const meta = ctx.store.thread(threadId);
  if (!meta) return undefined;

  return ctx.store.mounts(meta.workspaceId, threadId)[0]?.path;
}

async function filesUnder(dir: string): Promise<string[]> {
  const entries = await readdir(dir, {
    withFileTypes: true,
    recursive: true,
  }).catch(() => []);

  return entries
    .filter(e => e.isFile() && !e.name.startsWith('.'))
    .map(e => join(e.parentPath, e.name))
    .sort();
}

const proofDir = (dir: string, threadId: string) =>
  join(threadPagesRoot(dir, threadId), 'proof');

async function proofIn(dir: string, threadId: string) {
  const root = proofDir(dir, threadId);
  const paths = await filesUnder(root);

  const files = await Promise.all(
    paths.slice(0, MAX_PROOF).map(async path => {
      const {size, mtimeMs} = await stat(path);

      return {
        path: relative(root, path),
        size,
        hash: sha(
          size > HASH_LIMIT ? `${size}:${mtimeMs}` : await readFile(path),
        ),
      };
    }),
  );

  return {files, left: Math.max(0, paths.length - MAX_PROOF)};
}

/** One repository as it is now: its frozen tree and what changed since the branch began. */
async function readRepo({key, dir, host}: Repo) {
  const missing: string[] = [];

  const head = await tryGit(host, dir, [
    'rev-parse',
    '--verify',
    'HEAD^{commit}',
  ]);

  if (!head) {
    missing.push(`${key} has no commits yet, so its changes are not shown.`);

    return {missing, files: []};
  }

  const began = await branchStart(host, dir);
  if (!began)
    missing.push(
      `Git can't tell where this branch began in ${key}, so only changes that aren't committed are shown.`,
    );

  const base = began ?? head;
  const tree = await workingTree(dir, head, [], host);
  const stats = await host.gitRaw(dir, [
    'diff',
    '--numstat',
    '--no-renames',
    '-z',
    base,
    tree,
    '--',
    '.',
    ...pathspecs([]),
  ]);

  // Against the files themselves: the tree leaves out what isn't committed of these.
  const secret = await host.gitRaw(dir, [
    'diff',
    '--name-only',
    '--no-renames',
    '-z',
    base,
    '--',
    ...SECRET_EXCLUDES.map(p => `:(glob)**/${p}`),
  ]);

  const hidden = secret.split('\0').filter(Boolean);
  if (hidden.length)
    missing.push(
      `Changed, but not shown because it may hold secrets: ${hidden.join(', ')}`,
    );

  const count = (n: string | undefined) => (n === '-' ? null : Number(n));
  const files = stats
    .split('\0')
    .filter(Boolean)
    .map(line => {
      const [added, removed, ...path] = line.split('\t');

      return {
        path: path.join('\t'),
        added: count(added),
        removed: count(removed),
      };
    });

  return {missing, files, repo: {key, head, base, tree}};
}

/**
 * The commit the branch left the main one at. Worktrees start from the remote's, which the local one may be behind, so
 * it's the later of the two: the work of others in between isn't the card's.
 */
async function branchStart(
  host: GitHost,
  dir: string,
): Promise<string | undefined> {
  const main = await defaultBranch(dir).catch(() => null);
  let best: {commit: string; ahead: number} | undefined;

  for (const ref of [`origin/${main ?? 'main'}`, ...(main ? [main] : [])]) {
    const commit = await tryGit(host, dir, ['merge-base', ref, 'HEAD']);
    if (!commit) continue;
    const ahead = Number(
      await host.git(dir, ['rev-list', '--count', `${commit}..HEAD`]),
    );

    if (!best || ahead < best.ahead) best = {commit, ahead};
  }

  return best?.commit;
}

/** The files that differ between two saved trees; undefined when git no longer has one of them. */
async function changedBetween(
  repos: readonly Repo[],
  before: FlowEvidence,
  now: Pick<FlowEvidence, 'repos' | 'proof'>,
): Promise<string[] | undefined> {
  const changed: string[] = [];

  for (const r of now.repos) {
    const old = before.repos.find(x => x.key === r.key);
    const repo = repos.find(x => x.key === r.key);
    if (!old || !repo) return undefined;
    if (old.tree === r.tree) continue;
    const names = await tryGit(repo.host, repo.dir, [
      'diff',
      '--name-only',
      '--no-renames',
      '-z',
      old.tree,
      r.tree,
    ]);

    if (names === null) return undefined;
    changed.push(...names.split('\0').filter(Boolean));
  }

  const hashes = new Map(before.proof.map(p => [p.path, p.hash]));

  for (const p of now.proof) {
    if (hashes.get(p.path) !== p.hash) changed.push(`proof/${p.path}`);
    hashes.delete(p.path);
  }

  changed.push(...[...hashes.keys()].map(p => `proof/${p}`));

  return changed;
}

/**
 * Freezes what a gate's question is about: the working files as git would store them, uncommitted and new ones too,
 * and the proof the agent saved. Likely secrets and ignored files are left out, as in the thread's own snapshots.
 */
export async function captureEvidence(
  ctx: AppContext,
  item: FlowItem,
  /** The card's attempts before the one under way. */
  attempts: readonly FlowAttempt[],
  /** What the person looked at last, to say what's different now. */
  last: FlowEvidence | undefined,
): Promise<FlowEvidence> {
  const {threadId} = item;
  const events = await ctx.threads.events(threadId);
  const repos = await reposOf(ctx, threadId);
  const missing: string[] = [];
  const found: FlowEvidence['repos'] = [];
  const files: FlowEvidence['files'] = [];
  const proof: FlowEvidence['proof'] = [];
  /** Something about the files is left out, so finding none doesn't mean there are none. */
  let unsure = false;

  /** An email, a post or a plan: what the agent handed in is all there is to see. */
  const onlyWords = repos.length === 0 && Boolean(item.attempt.handIn);

  const proofRoot = proofRootOf(ctx, threadId);

  if (proofRoot) {
    const saved = await proofIn(proofRoot, threadId);
    proof.push(...saved.files);
    if (saved.left)
      missing.push(`${saved.left} more proof files are not listed.`);
  }

  if (repos.length === 0 && !onlyWords)
    missing.push(
      'There is no git repository, so changes to files are not shown.',
    );

  for (const repo of repos) {
    try {
      const read = await readRepo(repo);
      missing.push(...read.missing);
      if (read.repo) found.push(read.repo);
      unsure ||= read.missing.length > 0;
      files.push(...read.files);
    } catch (err) {
      // Said rather than thrown: the person can still decide, knowing what they don't see.
      missing.push(
        `The changes in ${repo.key} could not be read: ${(err as Error).message.split('\n')[0]?.slice(0, 200)}`,
      );
    }
  }

  if (found.length > 0 && files.length === 0 && !unsure)
    missing.push('No files were changed.');
  if (proof.length === 0 && !onlyWords)
    missing.push(
      'The agent saved no proof files (screenshots, recordings, logs).',
    );

  for (const r of item.attempt.review?.reviewers ?? [])
    if (r.status !== 'checked')
      missing.push(
        r.status === 'removed'
          ? `${r.name} stopped reviewing this stage before it answered.`
          : r.status === 'skipped'
            ? `You went on without ${r.name}'s review.`
            : `${r.name} did not finish its review.`,
      );

  const state = stateOf(found, repos.length, events);
  const passed = passedOn(state, [...attempts, item.attempt]);
  if (item.attempt.checks && item.attempt.checks.files !== state)
    missing.push('The files changed after the checks ran.');

  const now = {repos: found, proof};
  const turn = events.at(-1)?.seq ?? -1;

  return {
    id: randomUUID(),
    attemptId: item.attempt.id,
    at: Date.now(),
    fingerprint: sha(
      JSON.stringify([
        item.objective,
        item.attempt.id,
        item.attempt.handIn,
        found.map(r => [r.key, r.head, r.tree]),
        proof,
        // Without all the files to go by, anything done in the thread may be a change.
        ...(found.length < repos.length || found.length === 0 ? [turn] : []),
      ]),
    ),
    turn,
    ...now,
    files: files.slice(0, MAX_FILES),
    fileCount: files.length,
    ...(last && {changed: await changedBetween(repos, last, now)}),
    ...(passed.length && {checks: passed}),
    missing,
  };
}

/** The agent's last message at the time, read from the thread. */
export function saidThen(
  events: readonly CoreEvent[],
  evidence: FlowEvidence,
): string {
  return runDigest(events.filter(e => e.seq <= evidence.turn)).answer;
}

/** The change as a diff, from the frozen trees, so later edits aren't in it. */
export async function frozenDiff(
  ctx: AppContext,
  item: FlowItem,
  evidence: FlowEvidence,
): Promise<string> {
  const repos = await reposOf(ctx, item.threadId);

  const diffs = await Promise.all(
    evidence.repos.map(({key, base, tree}) => {
      const repo = repos.find(r => r.key === key);
      if (!repo) throw new Error(`${key} is gone.`);

      return repo.host.gitRaw(repo.dir, [
        'diff',
        '--no-color',
        '--no-ext-diff',
        '--no-renames',
        base,
        tree,
        '--',
        '.',
        ...pathspecs([]),
      ]);
    }),
  );

  return diffs.join('\n');
}

/** The proof as text, for a reader that can't open files. One that changed since is named but not shown. */
export async function frozenProof(
  ctx: AppContext,
  item: FlowItem,
  evidence: FlowEvidence,
  budget: number,
): Promise<string> {
  const dir = proofRootOf(ctx, item.threadId);
  const parts: string[] = [];
  let left = budget;

  for (const p of evidence.proof) {
    let note = 'not shown: it is not text';

    if (TEXT.has(extname(p.path).toLowerCase())) {
      note = 'not shown: it is too long';

      // By the size it had, before opening it: a log can be bigger than memory.
      if (p.size <= left) {
        note = 'not shown: it changed since';

        if (dir) {
          const path = join(proofDir(dir, item.threadId), p.path);
          const now = await stat(path).catch(() => undefined);

          if (now?.size === p.size) {
            const data = await readFile(path);

            if (sha(data) === p.hash) {
              left -= data.length;
              note = `\n${data.toString('utf8')}`;
            }
          }
        }
      }
    }

    parts.push(`### ${p.path} (${p.size} bytes) ${note}`);
  }

  return parts.join('\n\n');
}
