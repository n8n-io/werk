import {ipcErrorMessage} from '../../lib/ipc-error';

/**
 * What "Copy Relative Path" gives: the path inside its project folder, or the folder's name for a top-level folder
 * row, which has nothing inside to show.
 */
export const relOf = (path: string): string => {
  const i = path.indexOf('/');

  return i < 0 ? path : path.slice(i + 1);
};

/** What copying a tree path needs: the clipboard, the host's full path on this computer (local hosts only), and a toast. */
export interface CopyPathDeps {
  writeText: (text: string) => Promise<void>;
  fullPath?: (path: string) => Promise<string | null>;
  notify: (message: string, tone?: 'done' | 'error') => void;
}

/**
 * Copies a tree row's path ("folder-name/rest"): `full` as this computer sees it, `relative` without its folder (see
 * relOf). Where the host has no path on this computer (a remote host, or a cloud thread's sandbox), `full` copies the
 * tree's own path. Says so either way, since a menu click shows nothing else.
 */
export async function copyTreePath(
  path: string,
  kind: 'full' | 'relative',
  {writeText, fullPath, notify}: CopyPathDeps,
): Promise<void> {
  try {
    const text =
      kind === 'relative' ? relOf(path) : ((await fullPath?.(path)) ?? path);

    await writeText(text);
    notify(kind === 'relative' ? 'Copied relative path' : 'Copied path');
  } catch (err) {
    notify(`Couldn't copy path: ${ipcErrorMessage(err)}`, 'error');
  }
}
