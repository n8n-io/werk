import {existsSync, readdirSync, readFileSync, statSync} from 'node:fs';
import {join, resolve} from 'node:path';

/**
 * Answers worked out from a local repository's refs (its branches, remotes and checkouts), kept until those change.
 * Listing branches sorts them by commit date, which reads a commit per ref: in a repository with thousands of remote
 * branches that is most of the cost, and it is the same answer until a ref moves. Whether one moved is told from the
 * files git keeps them in, which takes a fraction of a millisecond to check.
 */

/** How long an answer is kept even when nothing looks changed: a backstop for file systems with coarse timestamps. */
const MAX_AGE_MS = 30_000;
const MAX_CACHE_ENTRIES = 2_000;

/** Internal snapshot ref namespaces that don't affect branches, remotes or checkouts. */
const IGNORED_REF_DIRS = new Set(['rokura', 'rokura-turns']);

const cache = new Map<string, {stamp: string; at: number; value: unknown}>();

/** The checkout's own git folder and the one its repository shares (the same unless it's a linked worktree). */
function gitDirs(root: string): {own: string; common: string} | null {
  const dotGit = join(root, '.git');
  const st = statSync(dotGit, {throwIfNoEntry: false});
  if (!st) return null;
  let own = dotGit;

  if (!st.isDirectory()) {
    const to = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'))?.[1];
    if (!to) return null;
    own = resolve(root, to.trim());
  }

  const commondir = join(own, 'commondir');
  const common = existsSync(commondir)
    ? resolve(own, readFileSync(commondir, 'utf8').trim())
    : own;

  return {own, common};
}

/** A file's identity and last change: it differs once git rewrites it, which it does by renaming a new file over it. */
function fileStamp(path: string): string {
  const s = statSync(path, {bigint: true, throwIfNoEntry: false});

  return s ? `${s.ino}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` : '-';
}

/** Every loose ref under `dir`, and the folders they're in (creating or deleting one changes its folder's stamp). */
function treeStamp(dir: string, out: string[], isRefsRoot = false): void {
  out.push(`${dir}=${fileStamp(dir)}`);
  let entries;

  try {
    entries = readdirSync(dir, {withFileTypes: true});
  } catch {
    return;
  }

  for (const e of entries) {
    if (isRefsRoot && e.isDirectory() && IGNORED_REF_DIRS.has(e.name)) continue;
    const path = join(dir, e.name);
    if (e.isDirectory()) treeStamp(path, out);
    else out.push(`${path}=${fileStamp(path)}`);
  }
}

/**
 * What the refs of the repository checked out at `root` look like on disk: its HEADs, loose and packed refs, its
 * linked worktrees (their HEADs and where they are) and its config (for the remotes). Null when they can't be read this
 * way, such as with the reftable format, and then nothing is cached.
 */
export function refStamp(root: string): string | null {
  try {
    const dirs = gitDirs(root);
    if (!dirs) return null;
    const {own, common} = dirs;
    if (existsSync(join(common, 'reftable'))) return null;
    const out = [own, common];

    for (const file of [
      join(own, 'HEAD'),
      join(common, 'HEAD'),
      join(common, 'packed-refs'),
      join(common, 'config'),
      join(own, 'config.worktree'),
    ])
      out.push(fileStamp(file));

    treeStamp(join(common, 'refs'), out, true);
    const worktrees = join(common, 'worktrees');
    out.push(fileStamp(worktrees));

    for (const id of existsSync(worktrees) ? readdirSync(worktrees) : []) {
      out.push(
        id,
        fileStamp(join(worktrees, id, 'HEAD')),
        fileStamp(join(worktrees, id, 'gitdir')),
      );
    }

    return out.join('\n');
  } catch {
    return null;
  }
}

/**
 * `read`'s answer for the repository at `root`, kept under `what` while its refs stay as they are. The refs are looked
 * at before `read` runs, so a change made while it runs makes the next call read again. Callers mustn't change what
 * they get back: later callers get the same value.
 */
export function byRefs<T>(
  root: string,
  what: string,
  read: () => Promise<T>,
): Promise<T> {
  const stamp = refStamp(root);
  if (stamp === null) return read();
  const key = `${what}\0${root}`;
  const hit = cache.get(key);
  if (hit && hit.stamp === stamp && Date.now() - hit.at < MAX_AGE_MS)
    return hit.value as Promise<T>;

  const value = read();
  const entry = {stamp, at: Date.now(), value};

  if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }

  cache.set(key, entry);
  // A failure isn't kept: the next call tries again.
  value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key);
  });

  return value;
}
