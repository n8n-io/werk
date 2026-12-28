import {existsSync} from 'node:fs';
import {join} from 'node:path';

import {
  type MemoryEntry,
  MemoryFields,
  MemoryScope,
  type MemoryStore,
  memoryScopeKey,
  normalizeMemoryScope,
} from '@n8n-werk/protocol';

import {documentStorage} from '../data/file-documents';
import {JsonDoc} from '../data/json-doc';
import type {DocumentStorage} from '../data/storage';
import type {MemoryWatch} from '../memory-watch';
import {normalize} from '../memory-watch/text';
import {readJsonFile} from '../stores/json-file';

/**
 * Takes in the long-term memory of an earlier data folder, once. When the app was renamed, the new folder could
 * already exist (a dev build had made it), so the old one was never moved and everything learned there stayed behind.
 * This brings over its entries and what the user rejected, and follows repositories whose remote changed since: the
 * same folder on disk with a new remote is the same project, so its memory moves to the new remote, both for what is
 * imported and for entries already here under the old one.
 */

export interface LegacyImport {
  /** Entries taken in. */
  entries: number;
  /** Entries already here that moved to a repository's new remote. */
  moved: number;
  /** Rejected texts carried over, so they aren't suggested again. */
  rejections: number;
}

interface FolderRemote {
  path: string;
  remote: string;
}

const readJson = (file: string): unknown => readJsonFile(file, undefined);

/** Each folder of a saved workspace that is a checkout of a repository, with the remote it had. */
function legacyRemotes(workspace: unknown): FolderRemote[] {
  const raw = workspace as
    | {workspaces?: unknown; projects?: unknown}
    | undefined;

  const projects = raw?.workspaces ?? raw?.projects;

  if (!Array.isArray(projects)) return [];

  return projects.flatMap(p => {
    const sources = (p as {sources?: unknown})?.sources;
    if (!Array.isArray(sources)) return [];

    return sources.flatMap(s => {
      const {path, repo} = (s ?? {}) as {
        path?: unknown;
        repo?: {remote?: unknown};
      };

      return typeof path === 'string' && typeof repo?.remote === 'string'
        ? [{path, remote: repo.remote}]
        : [];
    });
  });
}

/** An entry of a saved store, when it still has the shape entries have today. */
function legacyEntry(raw: unknown): MemoryEntry | undefined {
  const e = raw as Partial<MemoryEntry> | undefined;
  const scope = MemoryScope.safeParse(normalizeMemoryScope(e?.scope));
  const fields = MemoryFields.safeParse(e);

  if (
    !e ||
    !scope.success ||
    !fields.success ||
    typeof e.id !== 'string' ||
    typeof e.source !== 'string' ||
    typeof e.createdAt !== 'number' ||
    (e.status !== 'active' && e.status !== 'stale') ||
    (e.origin !== 'user' && e.origin !== 'agent' && e.origin !== 'tool')
  )
    return undefined;

  return {
    ...fields.data,
    id: e.id,
    scope: scope.data,
    topic: fields.data.topic ?? 'general',
    source: e.source,
    origin: e.origin,
    status: e.status,
    createdAt: e.createdAt,
    updatedAt: typeof e.updatedAt === 'number' ? e.updatedAt : e.createdAt,
    version: typeof e.version === 'number' ? e.version : 1,
  };
}

export async function importLegacyMemory(opts: {
  legacyDir: string;
  dataDir: string;
  /** Where the note of what was imported is kept; files in the data folder when absent. */
  storage?: DocumentStorage;
  memory: MemoryStore & {
    adopt(
      entries: readonly MemoryEntry[],
      reason: string,
    ): Promise<MemoryEntry[]>;
    rescope(
      from: MemoryScope,
      to: MemoryScope,
      reason: string,
    ): Promise<number>;
  };
  watch: Pick<MemoryWatch, 'importRejections'>;
  /** The folders of today's projects that are checkouts, with their remotes. */
  remotes: readonly FolderRemote[];
}): Promise<LegacyImport | undefined> {
  const {legacyDir, memory} = opts;
  const marker = new JsonDoc<Record<string, unknown>>(
    documentStorage(opts.storage ?? opts.dataDir).documents,
    'memory/imported.json',
    () => ({}),
  );

  const done = await marker.read();
  const stored = readJson(join(legacyDir, 'memory', 'memory.json')) as
    | {entries?: unknown}
    | undefined;

  if (
    legacyDir in done ||
    legacyDir === opts.dataDir ||
    !existsSync(legacyDir) ||
    !Array.isArray(stored?.entries)
  )
    return undefined;

  // A folder that had one remote then and has another now: the repository was renamed or moved.
  const now = new Map(opts.remotes.map(r => [r.path, r.remote]));
  const renamed = new Map<string, string>();

  for (const r of legacyRemotes(readJson(join(legacyDir, 'workspace.json')))) {
    const remote = now.get(r.path);
    if (remote && remote !== r.remote) renamed.set(r.remote, remote);
  }

  const current = (scope: MemoryScope): MemoryScope =>
    scope.kind === 'repo' && renamed.has(scope.remote)
      ? {kind: 'repo', remote: renamed.get(scope.remote)!}
      : scope;

  let moved = 0;

  for (const [from, to] of renamed)
    moved += await memory.rescope(
      {kind: 'repo', remote: from},
      {kind: 'repo', remote: to},
      `The repository moved from ${from} to ${to}.`,
    );

  // What says the same as an entry already here, in the same memory, stays behind.
  const here = new Map<string, Set<string>>();

  const textsOf = async (scope: MemoryScope) => {
    const key = memoryScopeKey(scope);
    let texts = here.get(key);

    if (!texts) {
      texts = new Set(
        (await memory.find({scopes: [scope], all: true, limit: 500})).map(e =>
          normalize(e.text),
        ),
      );

      here.set(key, texts);
    }

    return texts;
  };

  const fresh: MemoryEntry[] = [];

  for (const raw of stored.entries) {
    const parsed = legacyEntry(raw);
    if (!parsed) continue;
    const entry = {...parsed, scope: current(parsed.scope)};
    const texts = await textsOf(entry.scope);
    const text = normalize(entry.text);
    if (texts.has(text)) continue;
    texts.add(text);
    fresh.push(entry);
  }

  const taken = await memory.adopt(
    fresh,
    `Brought over from an earlier data folder (${legacyDir}).`,
  );

  const watch = readJson(join(legacyDir, 'memory', 'watch.json')) as
    | {tombstones?: unknown}
    | undefined;

  const rejections = Array.isArray(watch?.tombstones)
    ? watch.tombstones.filter((t): t is string => typeof t === 'string')
    : [];

  opts.watch.importRejections(rejections);

  const result = {entries: taken.length, moved, rejections: rejections.length};
  await marker.write({...done, [legacyDir]: {at: Date.now(), ...result}});

  return result;
}
