import {randomUUID} from 'node:crypto';
import {
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {join} from 'node:path';

import {isInside} from '../canvas/preview-files';

/** Beside the mods, which import `../.types/werk.d.ts`. The dot keeps it from being taken for a mod. */
const TYPES_DIR = '.types';
const TYPES_FILE = 'werk.d.ts';

const GITIGNORE = [
  '# Types for writing mods: n8n Werk writes them here on each computer, so they are never committed.',
  TYPES_FILE,
  `${TYPES_FILE}.*.tmp`,
  '.gitignore',
  '',
].join('\n');

/** In the heading of every version of the types (`scripts/mod-types.ts`): a file without it is someone's own. */
const WRITTEN_BY_WERK = 'n8n Werk writes this file';

/** The file's text, or null when there is none. One that can't be read throws, so it's never taken for missing. */
const read = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
};

/**
 * Replaces a file, or a link in its place. The repository can hold a link under any name it can guess, so the new file
 * gets one it can't.
 */
function replaceFile(path: string, data: string): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, data, {flag: 'wx'});

  try {
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, {force: true});
    throw err;
  }
}

/**
 * Puts the types that came with this version of the app (`source`) beside the mods in `modsDir`, so an editor finds
 * them. They are only for editors: a mod runs the same without them, so failing to write them is no more than a warning.
 * A file there that n8n Werk didn't write stays as it is.
 *
 * `workspaceDir` is given for a workspace's mods. Its folders come from a repository, whose links could lead anywhere, so
 * nothing is written when they lead out of the workspace.
 */
export function placeModTypes(
  modsDir: string,
  source: string,
  workspaceDir?: string,
): void {
  try {
    if (
      workspaceDir &&
      !isInside(realpathSync(workspaceDir), realpathSync(modsDir))
    )
      return;

    const types = readFileSync(source, 'utf8');
    const dir = join(modsDir, TYPES_DIR);
    mkdirSync(dir, {recursive: true});

    // This one is Werk's own, so it's never a link.
    if (!lstatSync(dir).isDirectory()) return;

    const file = join(dir, TYPES_FILE);
    const current = read(file);

    // Before anything is written: the `.gitignore` would hide someone's own file from git.
    if (current !== null && !current.includes(WRITTEN_BY_WERK)) {
      console.warn(
        `[mods] kept ${file}, which n8n Werk didn't write. Rename or remove it to get the types.`,
      );

      return;
    }

    if (read(join(dir, '.gitignore')) === null) {
      writeFileSync(join(dir, '.gitignore'), GITIGNORE, {flag: 'wx'});
    }

    if (current !== types) replaceFile(file, types);
  } catch (err) {
    console.warn(`[mods] couldn't write the types in ${modsDir}:`, err);
  }
}
