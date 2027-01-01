import {createHash} from 'node:crypto';
import {
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  readSync,
  writeFileSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

/** Only this soon after it was written can a file change again and still look the same. */
const SETTLED_MS = 2_000;

/** Marks hashes made here: those from before left folders out. */
const VERSION = 'v2:';

export type ModEntry =
  | {kind: 'file'; size: number; look: string}
  | {kind: 'link'; target: string}
  /** It couldn't be read, or is neither a file nor a folder. */
  | {kind: 'unreadable'};

/** Everything in a mod's folder as it was read once. */
export interface ModContents {
  /** Names all of it: what an approval is for. */
  hash: string;
  /** By path from the folder, with `/`. */
  entries: ReadonlyMap<string, ModEntry>;
}

/** What a folder looked like without opening its files, and the hash of what was in them. */
interface Remembered {
  look: string;
  hash: string;
}

export const isContentHash = (hash: string | undefined): hash is string =>
  Boolean(hash?.startsWith(VERSION));

const DATA_FILES =
  /(^|\/)(\.ds_store|thumbs\.db|desktop\.ini)$|\.(json|jsonl|log|txt|md|csv|(db|sqlite3?)(-wal|-shm|-journal)?|png|jpe?g|gif|webp|ico|mp3|wav|ogg)$/i;

/**
 * Whether a file only holds data, which the user's own mods may keep in their folder as they run. Nothing here runs
 * unless code that was approved makes it; `mod.json` and `package.json` say what runs.
 */
export const isDataFile = (path: string): boolean =>
  DATA_FILES.test(path) && !/(^|\/)(mod|package)\.json$/i.test(path);

const sha256 = (text: string): string =>
  createHash('sha256').update(text).digest('hex');

/**
 * Reads mods' folders whole, `node_modules` and hidden folders too. A file is opened again only when its size, times or
 * place on disk changed, so a folder that was read before costs a look at each file, also after a restart.
 */
export class ModContentsReader {
  /** By folder, then by path in it. */
  private readonly digests = new Map<
    string,
    Map<string, {look: string; digest: string}>
  >();

  private readonly folders: Map<string, Remembered>;
  private readonly buffer = Buffer.allocUnsafe(256 * 1024);

  /** `memory` is a file to remember folders in from one start of the app to the next. */
  constructor(private readonly memory?: string) {
    this.folders = this.recall();
  }

  /**
   * `skip` is for what the app itself is writing into the folder right now, by its whole path. `counts` says which
   * files, by their path in the folder, the hash is of; all are listed.
   */
  read(
    folder: string,
    skip: (path: string) => boolean = () => false,
    counts: (path: string) => boolean = () => true,
  ): ModContents {
    const all = look(folder, skip);
    const entries = new Map([...all].filter(([path]) => counts(path)));
    const settled = [...entries.values()].every(isSettled);
    const seen = VERSION + sha256(JSON.stringify([...entries]));
    const before = this.folders.get(folder);
    if (before?.look === seen) return {hash: before.hash, entries: all};

    const hash = this.hashOf(folder, entries);

    if (settled) {
      this.folders.set(folder, {look: seen, hash});
      this.remember();
    }

    return {hash, entries: all};
  }

  /** Forgets the folders that aren't mods any more. */
  keepOnly(folders: ReadonlySet<string>): void {
    let forgot = false;

    for (const folder of this.digests.keys())
      if (!folders.has(folder)) this.digests.delete(folder);

    for (const folder of this.folders.keys())
      if (!folders.has(folder)) forgot = this.folders.delete(folder);

    if (forgot) this.remember();
  }

  private hashOf(
    folder: string,
    entries: ReadonlyMap<string, ModEntry>,
  ): string {
    const before = this.digests.get(folder);
    const digests = new Map<string, {look: string; digest: string}>();

    const lines = [...entries].map(([path, entry]) => {
      if (entry.kind === 'link') return [path, 'link', entry.target];
      if (entry.kind === 'unreadable') return [path, 'unreadable'];

      const known = before?.get(path);

      try {
        const digest =
          known?.look === entry.look
            ? known.digest
            : this.digest(join(folder, path));

        if (isSettled(entry)) digests.set(path, {look: entry.look, digest});

        return [path, 'file', digest];
      } catch {
        return [path, 'unreadable'];
      }
    });

    this.digests.set(folder, digests);

    return VERSION + sha256(JSON.stringify(lines));
  }

  private digest(path: string): string {
    const hash = createHash('sha256');
    const fd = openSync(path, 'r');

    try {
      let read;

      while ((read = readSync(fd, this.buffer, 0, this.buffer.length, null)))
        hash.update(this.buffer.subarray(0, read));
    } finally {
      closeSync(fd);
    }

    return hash.digest('hex');
  }

  private recall(): Map<string, Remembered> {
    try {
      const saved = JSON.parse(
        readFileSync(this.memory ?? '', 'utf8'),
      ) as Record<string, Remembered>;

      return new Map(
        Object.entries(saved).filter(
          ([, was]) =>
            typeof was?.look === 'string' &&
            typeof was.hash === 'string' &&
            isContentHash(was.look) &&
            isContentHash(was.hash),
        ),
      );
    } catch {
      return new Map();
    }
  }

  private remember(): void {
    if (!this.memory) return;

    try {
      mkdirSync(dirname(this.memory), {recursive: true});
      writeFileSync(
        this.memory,
        JSON.stringify(Object.fromEntries(this.folders)),
      );
    } catch {
      // Without it the files are only read again.
    }
  }
}

/** The last part of a look is when the file last changed, in milliseconds. */
const isSettled = (entry: ModEntry): boolean =>
  entry.kind !== 'file' ||
  Date.now() - Number(entry.look.split(':').at(-1)) > SETTLED_MS;

/** Lists all that is in a folder, without opening files or following links. */
function look(
  folder: string,
  skip: (path: string) => boolean,
): Map<string, ModEntry> {
  const found: Array<[string, ModEntry]> = [];

  const entryOf = (path: string): ModEntry => {
    const stat = lstatSync(path, {bigint: true});
    if (stat.isSymbolicLink())
      return {kind: 'link', target: readlinkSync(path)};
    if (!stat.isFile()) return {kind: 'unreadable'};

    // A program can set when a file says it was written, but not when it was changed.
    const changed = stat.ctimeMs > stat.mtimeMs ? stat.ctimeMs : stat.mtimeMs;

    return {
      kind: 'file',
      size: Number(stat.size),
      look: [stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, changed].join(
        ':',
      ),
    };
  };

  const walk = (dir: string, prefix: string) => {
    let items;

    try {
      items = readdirSync(dir, {withFileTypes: true});
    } catch {
      found.push([prefix, {kind: 'unreadable'}]);

      return;
    }

    for (const item of items) {
      const path = join(dir, item.name);
      if (skip(path)) continue;

      if (item.isDirectory()) {
        walk(path, `${prefix}${item.name}/`);
        continue;
      }

      try {
        found.push([prefix + item.name, entryOf(path)]);
      } catch {
        found.push([prefix + item.name, {kind: 'unreadable'}]);
      }
    }
  };

  walk(folder, '');
  found.sort(([a], [b]) => (a < b ? -1 : 1));

  return new Map(found);
}
