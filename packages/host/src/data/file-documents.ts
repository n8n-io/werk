import {createHash} from 'node:crypto';
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import {dirname, join} from 'node:path';

import {
  appendLinesDurable,
  readLines,
  writeFileAtomic,
} from '../stores/durable-file';
import type {DocumentStorage, DocumentStore, EntryLog} from './storage';

/** Documents as files in the data folder, each replaced whole and private to the user. */
export class FileDocuments implements DocumentStore {
  constructor(readonly dataDir: string) {}

  async read(name: string): Promise<string | undefined> {
    try {
      return readFileSync(this.path(name), 'utf8');
    } catch {
      return undefined;
    }
  }

  async write(name: string, text: string): Promise<void> {
    const path = this.path(name);
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    writeFileAtomic(path, text);
  }

  async version(name: string): Promise<number> {
    const stat = statSync(this.path(name), {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (!stat) return 0;

    // Atomic replacements can share an mtime but have different inodes. Include size for appended logs.
    // Six bytes keep the token exact as a JS number; reserve zero for missing documents.
    return (
      1 +
      createHash('sha256')
        .update(`${stat.ino}:${stat.mtimeNs}:${stat.size}`)
        .digest()
        .readUIntBE(0, 6)
    );
  }

  async setAside(name: string, reason: string): Promise<void> {
    const path = this.path(name);
    const aside = `${path}.corrupt-${Date.now()}`;
    console.error(
      `${path} couldn't be read (${reason}); moved it to ${aside}.`,
    );

    try {
      renameSync(path, aside);
    } catch {}
  }

  private path(name: string): string {
    return join(this.dataDir, name);
  }
}

/** Logs as JSON Lines files, each append flushed to disk before it resolves. */
export class FileEntryLog implements EntryLog {
  constructor(readonly dataDir: string) {}

  async append(stream: string, entries: readonly unknown[]): Promise<void> {
    if (entries.length === 0) return;
    const path = join(this.dataDir, stream);
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    appendLinesDurable(
      path,
      entries.map(e => JSON.stringify(e)),
    );
  }

  async replace(stream: string, entries: readonly unknown[]): Promise<void> {
    const path = join(this.dataDir, stream);
    mkdirSync(dirname(path), {recursive: true, mode: 0o700});
    writeFileAtomic(path, entries.map(e => `${JSON.stringify(e)}\n`).join(''));
  }

  async read<T>(stream: string): Promise<T[]> {
    return readLines<T>(join(this.dataDir, stream));
  }

  async streams(prefix: string): Promise<string[]> {
    const dir = prefix.includes('/')
      ? prefix.slice(0, prefix.lastIndexOf('/'))
      : '';

    let names: string[];

    try {
      names = readdirSync(join(this.dataDir, dir));
    } catch {
      return [];
    }

    return names
      .map(n => (dir ? `${dir}/${n}` : n))
      .filter(n => n.startsWith(prefix) && n.endsWith('.jsonl'))
      .sort();
  }
}

/** The documents and logs to keep a store in: given as such, or files in a data folder. */
export function documentStorage(
  where: string | DocumentStorage,
): DocumentStorage {
  return typeof where === 'string'
    ? {documents: new FileDocuments(where), logs: new FileEntryLog(where)}
    : where;
}
