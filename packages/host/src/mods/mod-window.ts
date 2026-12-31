import {createHash} from 'node:crypto';
import {closeSync, fstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {isAbsolute, relative, resolve, sep} from 'node:path';

import type {ModManifest} from '@n8n-werk/protocol/host-api/mods';

/** The largest script a mod may run in the window. */
const MAX_WINDOW_BYTES = 2 * 1024 * 1024;

/** A mod's script for the window as it was read: what a person is shown, approves, and what then runs. */
export interface WindowScript {
  file: string;
  /** Where it really is, for watching it. */
  path: string;
  /** The same within the mod's folder, as "folder/name". */
  within: string;
  text: string;
  /** Names the text together with the mod's permissions; an approval is for exactly this. */
  hash: string;
}

const TOO_LARGE = `is larger than ${MAX_WINDOW_BYTES / 1024 / 1024} MB`;

/** What a mod asks for, however its manifest orders it. */
export const permissionsKey = (manifest: ModManifest): string =>
  JSON.stringify([...new Set(manifest.permissions)].sort());

/** Reads a mod's window script from inside its folder; throws, saying why, when it can't be used. */
export function readWindowScript(
  folderPath: string,
  manifest: ModManifest,
): WindowScript | undefined {
  const file = manifest.window;
  if (!file) return undefined;

  if (!manifest.permissions?.includes('window.control'))
    throw new Error(
      '"window" needs the "window.control" permission in mod.json',
    );

  let path: string;
  const root = realpathSync(folderPath);

  try {
    // Followed through links, so none can lead to a file outside the mod.
    path = realpathSync(resolve(root, file));
  } catch {
    throw new Error(`"${file}" was not found`);
  }

  const rel = relative(root, path);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel))
    throw new Error(`"${file}" is outside the mod's folder`);

  const text = readText(path, file);
  const hash = createHash('sha256')
    .update(JSON.stringify([permissionsKey(manifest), text]))
    .digest('hex');

  return {file, path, within: rel.split(sep).join('/'), text, hash};
}

/** The size is checked on the open file and again while reading, as an editor may still be writing it. */
function readText(path: string, file: string): string {
  const fd = openSync(path, 'r');

  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error(`"${file}" is not a file`);
    if (stat.size > MAX_WINDOW_BYTES) throw new Error(`"${file}" ${TOO_LARGE}`);

    const bytes = Buffer.allocUnsafe(MAX_WINDOW_BYTES + 1);
    let length = 0;

    while (length < bytes.length) {
      const read = readSync(fd, bytes, length, bytes.length - length, null);
      if (read === 0) break;
      length += read;
    }

    if (length > MAX_WINDOW_BYTES) throw new Error(`"${file}" ${TOO_LARGE}`);

    return bytes.toString('utf8', 0, length);
  } finally {
    closeSync(fd);
  }
}
