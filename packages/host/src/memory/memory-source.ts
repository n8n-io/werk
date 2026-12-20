import {existsSync, readFileSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, join, relative, resolve} from 'node:path';

import {
  type MemoryEntry,
  type MemoryScope,
  memoryDetailsText,
  memoryScopeKey,
} from '@n8n-werk/protocol';

import {localGitProbe} from '../git/git-host';
import {sandboxMounts} from '../sources';
import type {WorkspaceStore} from '../stores/workspace-store';
import {projectMemoryScopes} from './long-term-memory';

const MAX_BYTES = 200_000;

/**
 * The current text of the file a memory entry was read from (`file:<path>`), looked up in the folders of the projects
 * that share the entry's scope. Only ever inside those folders; undefined when it's not there, too big or the scope
 * has no folders (the user's own, a system's).
 */
export function readMemorySource(
  store: WorkspaceStore,
  scope: MemoryScope,
  from: string,
): string | undefined {
  if (
    !from.startsWith('file:') ||
    scope.kind === 'user' ||
    scope.kind === 'system'
  )
    return undefined;
  const path = from.slice(5).trim();
  const key = memoryScopeKey(scope);

  for (const project of store.projects) {
    const s = projectMemoryScopes(store, project.id);
    if (![s.project, ...s.alsoRead].some(x => memoryScopeKey(x) === key))
      continue;

    for (const mount of sandboxMounts(project.sources)) {
      const file = isAbsolute(path)
        ? resolve(path)
        : resolve(join(mount.path, path));

      if (!existsSync(file)) continue;

      try {
        const real = realpathSync(file);
        const rel = relative(realpathSync(mount.path), real);
        if (rel.startsWith('..') || isAbsolute(rel)) continue;
        if (statSync(real).size > MAX_BYTES) return undefined;

        return readFileSync(real, 'utf8');
      } catch {
        // Unreadable: try the next folder.
      }
    }
  }

  return undefined;
}

/** The folders of the projects that share a scope; none for the user's own memory or a system's. */
function foldersOf(store: WorkspaceStore, scope: MemoryScope): string[] {
  if (scope.kind === 'user' || scope.kind === 'system') return [];
  const key = memoryScopeKey(scope);

  return [
    ...new Set(
      store.projects
        .filter(project => {
          const s = projectMemoryScopes(store, project.id);

          return [s.project, ...s.alsoRead].some(
            x => memoryScopeKey(x) === key,
          );
        })
        .flatMap(project => sandboxMounts(project.sources).map(m => m.path)),
    ),
  ];
}

/** Most names looked up in one pass, so a large memory doesn't turn into hundreds of searches. */
const MAX_NAMES = 60;

/**
 * The code an entry names, as it marks it: `backticked` identifiers that are clearly code (camelCase, PascalCase or
 * snake_case, six characters or more) and file paths with an extension. Plain words, commands, flags and values are
 * left out: only what a search of the code can settle.
 */
export function codeNames(entry: Pick<MemoryEntry, 'text' | 'details'>): {
  symbols: string[];
  paths: string[];
} {
  const symbols = new Set<string>();
  const paths = new Set<string>();
  const text = `${entry.text}\n${memoryDetailsText(entry.details)}`;

  for (const [, span] of text.matchAll(/`([^`\n]{3,200})`/g)) {
    const token = span!.trim().replace(/\(\)$/, '');
    if (/\s/.test(token)) continue;

    if (
      /^[\w.@-]+(\/[\w.@-]+)+\.[a-z]{1,5}$/i.test(token) &&
      !token.startsWith('~')
    )
      paths.add(token);
    else if (
      token.length >= 6 &&
      (/^[a-z]+(?:[A-Z][a-z0-9]+)+$/.test(token) ||
        /^(?:[A-Z][a-z0-9]+){2,}$/.test(token) ||
        /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/.test(token))
    )
      symbols.add(token);
  }

  return {symbols: [...symbols], paths: [...paths]};
}

/**
 * Asks git about a folder's tracked files: true when the command found something, false when it ran and found
 * nothing, undefined when that can't be told (not a repository, git missing, timed out).
 */
async function gitFinds(
  folder: string,
  args: readonly string[],
): Promise<boolean | undefined> {
  const {code, stdout} = await localGitProbe(folder, args, 10_000);

  if (code === 0) return stdout.trim().length > 0;

  // Exit 1 is git grep's "no match"; anything else says nothing about the code.
  return code === 1 ? false : undefined;
}

/**
 * For each entry, the code it names that the scope's folders no longer have: a symbol no tracked file mentions, a
 * file that isn't there under any folder. Only entries with something missing are returned. Nothing is concluded
 * when a folder can't be searched, so an entry is never called out of date on a failed lookup.
 */
export async function goneFromCode(
  store: WorkspaceStore,
  scope: MemoryScope,
  entries: readonly Pick<MemoryEntry, 'id' | 'text' | 'details'>[],
): Promise<Record<string, string[]>> {
  const folders = foldersOf(store, scope).filter(f => existsSync(f));
  if (!folders.length) return {};
  const known = new Map<string, boolean | undefined>();

  /** Whether any folder has it, asked once per name; gone only when every folder could be searched and none does. */
  const has = async (key: string, args: readonly string[]) => {
    if (!known.has(key) && known.size < MAX_NAMES) {
      const found = await Promise.all(folders.map(f => gitFinds(f, args)));
      known.set(
        key,
        found.includes(true)
          ? true
          : found.every(x => x === false)
            ? false
            : undefined,
      );
    }

    return known.get(key);
  };

  const out: Record<string, string[]> = {};

  for (const entry of entries) {
    const {symbols, paths} = codeNames(entry);
    const gone: string[] = [];

    for (const path of paths) {
      if (folders.some(f => existsSync(join(f, path)))) continue;
      // A path may be written from a package's folder rather than the root: its file is still tracked somewhere.
      const name = path.split('/').at(-1)!;
      const tracked = await has(`file:${name}`, [
        'ls-files',
        '--',
        `*/${name}`,
        name,
      ]);

      if (tracked === false) gone.push(path);
    }

    // Not in notes and plans: a name that only a document still mentions is gone from the code.
    for (const symbol of symbols)
      if (
        (await has(symbol, [
          'grep',
          '-l',
          '-F',
          '-e',
          symbol,
          '--',
          '.',
          ':(exclude)*.md',
        ])) === false
      )
        gone.push(symbol);

    if (gone.length) out[entry.id] = gone;
  }

  return out;
}
