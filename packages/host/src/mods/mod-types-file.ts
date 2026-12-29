import {lstatSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {writeFileAtomic} from '../stores/durable-file';

/** Beside the mods, which import `../.types/werk.d.ts`. The dot keeps it from being taken for a mod. */
const TYPES_DIR = '.types';
const TYPES_FILE = 'werk.d.ts';

const GITIGNORE =
  '# Types for writing mods: n8n Werk writes them here on each computer, so they are never committed.\n*\n';

const read = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

/**
 * Puts the types that came with this version of the app (`source`) beside the mods in `modsDir`, so an editor finds
 * them. They are only for editors: a mod runs the same without them, so failing to write them is no more than a warning.
 */
export function placeModTypes(modsDir: string, source: string): void {
  try {
    const types = readFileSync(source, 'utf8');
    const dir = join(modsDir, TYPES_DIR);
    mkdirSync(dir, {recursive: true});

    // A workspace's folder comes from its repository, which could point this one somewhere else.
    if (!lstatSync(dir).isDirectory()) return;

    if (read(join(dir, '.gitignore')) === null) {
      writeFileSync(join(dir, '.gitignore'), GITIGNORE, {flag: 'wx'});
    }

    const file = join(dir, TYPES_FILE);
    if (read(file) !== types) writeFileAtomic(file, types, 0o644);
  } catch (err) {
    console.warn(`[mods] couldn't write the types in ${modsDir}:`, err);
  }
}
