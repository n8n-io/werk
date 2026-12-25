import {realpathSync} from 'node:fs';
import path from 'node:path';

import type {WorkspaceView} from '../../../execution/sandbox.ts';

const WSL_UNC_PREFIX = /^(\\\\(?:wsl\.localhost|wsl\$)\\[^\\]+)(\\.*)?$/i;

function isCaseInsensitive(os: string): boolean {
  return os === 'darwin' || os === 'win32';
}

function foldCase(canonical: string, os: string): string {
  if (os === 'win32') {
    // A WSL UNC path on Windows targets a case-sensitive Linux filesystem, even in a mixed Windows/WSL workspace.
    const wsl = WSL_UNC_PREFIX.exec(canonical);
    if (wsl) return `${wsl[1]!.toLowerCase()}${wsl[2] ?? ''}`;
  }

  return isCaseInsensitive(os) ? canonical.toLowerCase() : canonical;
}

/**
 * Canonical key for a resolved file path, so two spellings of one file match: resolves symlinks on local filesystems
 * and folds case on darwin/win32 (except WSL UNC paths, whose Linux portion stays case-sensitive). A local file that
 * doesn't exist yet keeps its resolved path under its nearest existing folder's real one. Remote (cloud) paths are
 * never resolved against the host filesystem.
 */
export function overlapKey(
  resolved: string,
  opts: {os?: string; remote?: boolean} = {},
): string {
  const os = opts.os ?? process.platform;
  const remote = Boolean(opts.remote);
  let canonical = resolved;

  if (!remote && os === process.platform) {
    let rest = '';

    for (;;) {
      try {
        canonical = path.join(realpathSync.native(canonical), rest);
        break;
      } catch {
        // File or folder does not exist yet (e.g. write_file creating a new path).
        const parent = path.dirname(canonical);

        if (parent === canonical) {
          canonical = resolved;
          break;
        }

        rest = path.join(path.basename(canonical), rest);
        canonical = parent;
      }
    }
  }

  return foldCase(canonical, os);
}

/** The overlap key for a workspace path, or for the path text alone when the workspace refuses it. */
export function fileKey(workspace: WorkspaceView, p: string): string {
  const remote = Boolean(workspace.remote);
  // Local sandboxes use the host OS (with per-path WSL UNC handling in overlapKey); remote sandboxes use their own OS.
  const os = remote ? (workspace.platform?.os ?? 'linux') : process.platform;

  try {
    return overlapKey(workspace.resolve(p), {os, remote});
  } catch {
    // Refused path: avoid host filesystem calls (e.g. UNC SMB probes on Windows); key from the path text alone.
    const fallback = remote ? path.posix.resolve(p) : path.resolve(p);

    return foldCase(fallback, os);
  }
}

/** Per sandbox, the end of each file's queue: settles when the last call waiting for that file is done. */
const queues = new WeakMap<object, Map<string, Promise<void>>>();

/**
 * Runs `fn` once every earlier call holding the same file in the same sandbox is done, and holds the file until `fn`
 * settles, whether it succeeds, fails or throws. File tools wrap their read-change-write in it, so parallel calls (e.g.
 * from `run_script`'s `Promise.all`) can't read the same old text and overwrite each other. Calls on different files
 * don't wait. Aborting `signal` while waiting rejects without running `fn`, and the calls behind keep their place.
 */
export async function inFileTurn<T>(
  workspace: WorkspaceView,
  p: string,
  signal: AbortSignal,
  fn: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();

  const key = fileKey(workspace, p);
  let files = queues.get(workspace);

  if (!files) {
    files = new Map();
    queues.set(workspace, files);
  }

  const before = files.get(key);
  let release!: () => void;
  const done = new Promise<void>(resolve => (release = resolve));
  const tail = before ? before.then(() => done) : done;
  files.set(key, tail);

  try {
    if (before) await untilAborted(before, signal);
    signal.throwIfAborted();

    return await fn();
  } finally {
    release();

    // Forget the file once its queue drains; an aborted waiter can release before the calls ahead of it are done.
    void tail.then(() => {
      if (files.get(key) === tail) files.delete(key);
    });
  }
}

function untilAborted(wait: Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, {once: true});

    void wait.then(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    });
  });
}
