import {isAbsolute, relative, resolve} from 'node:path';

import {realish} from './canvas/preview-files';

/** The real path of `p`, resolving as much of it as exists, so a folder about to be made is judged by its parents. */
const real = (p: string): string => realish(resolve(p));

/**
 * Whether `folder` is `root` or inside it, symlinks resolved, so a link inside the root can't lead out of it. Always
 * true without a root: only a one-person server with `N8N_WERK_FOLDERS` has one.
 */
export function insideFoldersRoot(
  root: string | undefined,
  folder: string,
): boolean {
  if (!root) return true;
  const rel = relative(real(root), real(folder));

  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Throws unless `folder` is inside the server's folder root (see `insideFoldersRoot`). */
export function assertInsideFoldersRoot(
  root: string | undefined,
  folder: string,
): void {
  if (!insideFoldersRoot(root, folder))
    throw new Error(`Workspace folders on this server must be inside ${root}.`);
}
