import {realpathSync} from 'node:fs';
import path from 'node:path';

import type {WorkspaceView} from '../../../execution/sandbox.ts';

const CASE_INSENSITIVE_FS =
  process.platform === 'darwin' || process.platform === 'win32';

/**
 * Canonical key for a resolved file path, so two spellings of one file match: resolves symlinks and folds case on
 * darwin/win32. A file that doesn't exist yet keeps its resolved path under its nearest existing folder's real one.
 */
export function overlapKey(resolved: string): string {
  let canonical = resolved;
  let rest = '';

  for (;;) {
    try {
      canonical = path.join(realpathSync.native(canonical), rest);
      break;
    } catch {
      // Not there yet (e.g. write_file creating a file), or on a cloud sandbox whose paths only exist in the box.
      const parent = path.dirname(canonical);

      if (parent === canonical) {
        canonical = resolved;
        break;
      }

      rest = path.join(path.basename(canonical), rest);
      canonical = parent;
    }
  }

  return CASE_INSENSITIVE_FS ? canonical.toLowerCase() : canonical;
}

/** The overlap key for a workspace path, or for the path as given when the workspace refuses it. */
export function fileKey(workspace: WorkspaceView, p: string): string {
  let resolved: string;

  try {
    resolved = workspace.resolve(p);
  } catch {
    resolved = path.resolve(p);
  }

  return overlapKey(resolved);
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
