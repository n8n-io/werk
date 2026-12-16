import {ipcErrorMessage} from '../../lib/ipc-error';

/** The path without its folder: what "Copy Relative Path" gives, since a folder's own name isn't part of it. */
export const relOf = (path: string): string => {
  const i = path.indexOf('/');

  return i < 0 ? '' : path.slice(i + 1);
};

/** What copying a tree path needs: the clipboard, the host's full path on this computer (local hosts only), and a toast. */
export interface CopyPathDeps {
  writeText: (text: string) => Promise<void>;
  fullPath?: (path: string) => Promise<string | null>;
  notify: (message: string, tone?: 'done' | 'error') => void;
}

/**
 * Copies a tree row's path ("folder-name/rest"): `full` as this computer sees it (the tree's own path where the host
 * isn't this computer), `relative` without its folder. Says so either way, since a menu click shows nothing else.
 */
export async function copyTreePath(
  path: string,
  kind: 'full' | 'relative',
  {writeText, fullPath, notify}: CopyPathDeps,
): Promise<void> {
  try {
    let text: string | null = path;
    if (kind === 'relative') text = relOf(path);
    else if (fullPath) text = await fullPath(path);

    if (!text) {
      notify("Couldn't find the file on disk", 'error');

      return;
    }

    await writeText(text);
    notify(kind === 'relative' ? 'Copied relative path' : 'Copied path');
  } catch (err) {
    notify(`Couldn't copy path: ${ipcErrorMessage(err)}`, 'error');
  }
}
