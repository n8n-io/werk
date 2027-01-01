import {execFile} from 'node:child_process';
import {readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {promisify} from 'node:util';

import type {HostModContext, HostModDefinition} from '../.types/werk.d.ts';

// What the window can't know by itself: every thread and workspace, the files of the thread on screen, and how to
// open them.

const run = promisify(execFile);
const KEEP_MS = 10_000;
const MAX_FILES = 50_000;
const SKIP = new Set(['.git', 'node_modules', 'dist', 'build', '.venv']);

interface Listed {
  at: number;
  files: Promise<string[]>;
}

/** Only the palette may ask, not an agent. A Werk that doesn't know of that yet lets both. */
interface ForPeople {
  handle(
    method: string,
    answer: (payload: unknown) => unknown,
    options: {peopleOnly: true},
  ): () => void;
}

const git = async (dir: string, ...args: string[]): Promise<string[]> => {
  const {stdout} = await run('git', ['-C', dir, ...args], {
    maxBuffer: 64 * 1024 * 1024,
    timeout: 10_000,
    windowsHide: true,
  });

  return stdout.split('\0').filter(Boolean);
};

/** For a folder that isn't a repository: what is in it, without the folders nobody searches. */
async function walk(root: string): Promise<string[]> {
  const files: string[] = [];
  const folders = [''];

  for (let at = 0; at < folders.length && files.length < MAX_FILES; at++) {
    const folder = folders[at] ?? '';
    const entries = await readdir(join(root, folder), {
      withFileTypes: true,
    }).catch(() => []);

    for (const entry of entries) {
      const path = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isFile()) files.push(path);
      else if (entry.isDirectory() && !SKIP.has(entry.name)) folders.push(path);
    }
  }

  return files;
}

async function listFiles(dir: string): Promise<string[]> {
  try {
    const [all, gone] = await Promise.all([
      git(dir, 'ls-files', '-z', '-co', '--exclude-standard'),
      git(dir, 'ls-files', '-z', '-d'),
    ]);

    const deleted = new Set(gone);

    return [...new Set(all)].filter(path => !deleted.has(path));
  } catch {
    return walk(dir);
  }
}

/** The files changed since the last commit, or all of them before the first one. Those that are gone are left out. */
async function changedFiles(dir: string): Promise<string[]> {
  const hasCommit = await git(dir, 'rev-parse', '-q', '--verify', 'HEAD').then(
    () => true,
    () => false,
  );

  const [changed, added, gone] = await Promise.all([
    hasCommit
      ? git(
          dir,
          'diff',
          '--name-only',
          '--relative',
          '--diff-filter=d',
          '-z',
          'HEAD',
        )
      : git(dir, 'ls-files', '-z', '-c'),
    git(dir, 'ls-files', '-z', '-o', '--exclude-standard'),
    git(dir, 'ls-files', '-z', '-d'),
  ]).catch(() => [[], [], []]);

  const deleted = new Set(gone);

  return [...new Set([...changed, ...added])].filter(p => !deleted.has(p));
}

/** How well a path fits what's typed; 0 for not at all. The file's own name counts for more than its folders. */
export function fileScore(path: string, query: string): number {
  const full = path.toLowerCase();
  const name = full.slice(full.lastIndexOf('/') + 1);
  if (name === query || full === query) return 6;
  if (name.startsWith(query)) return 5;
  const at = name.indexOf(query);
  if (at > 0) return /[\s._-]/.test(name[at - 1] ?? '') ? 4 : 3;
  if (query.split(' ').every(term => full.includes(term))) return 2;
  if (query.length < 3 || query.includes(' ')) return 0;
  let found = 0;
  for (const char of full) if (char === query[found]) found++;

  return found === query.length ? 1 : 0;
}

export function findFiles(
  paths: readonly string[],
  typed: string,
  limit: number,
): string[] {
  const query = typed.trim().toLowerCase().replace(/\s+/g, ' ');

  return paths
    .map(path => ({path, score: fileScore(path, query)}))
    .filter(each => each.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.path.length - b.path.length ||
        a.path.localeCompare(b.path),
    )
    .slice(0, limit)
    .map(each => each.path);
}

const text = (payload: unknown, key: string): string => {
  const value = (payload as Record<string, unknown> | undefined)?.[key];

  return typeof value === 'string' ? value : '';
};

function start(ctx: HostModContext) {
  const kept = new Map<string, Listed>();
  const rpc: ForPeople = ctx.rpc;
  const people = {peopleOnly: true} as const;

  const files = (dir: string): Promise<string[]> => {
    const old = kept.get(dir);
    if (old && Date.now() - old.at < KEEP_MS) return old.files;
    const listed = {at: Date.now(), files: listFiles(dir)};
    kept.set(dir, listed);
    // One thread's folders at a time is what's searched; the rest would only take memory.
    if (kept.size > 8) kept.delete([...kept.keys()][0] ?? '');

    return listed.files;
  };

  rpc.handle(
    'everything',
    () => {
      // Bots' own workspaces aren't among these, so their conversations stay out.
      const workspaces = ctx.workspace
        .workspaces()
        .map(({id, name}) => ({id, name}));

      const known = new Set(workspaces.map(each => each.id));

      const threads = ctx.workspace
        .threads()
        .filter(thread => known.has(thread.workspaceId))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .map(
          ({id, title, workspaceId, branch, running, waiting, updatedAt}) => ({
            id,
            title,
            workspaceId,
            branch,
            running,
            waiting,
            updatedAt,
          }),
        );

      return {workspaces, threads};
    },
    people,
  );

  // With nothing typed: what changed since the last commit, which is what one mostly goes back to.
  rpc.handle(
    'files',
    async payload => {
      const thread = text(payload, 'thread');
      const query = text(payload, 'query').slice(0, 200);
      if (!thread) return [];
      const dirs = ctx.threads.workspaceDirs(thread);

      const each = await Promise.all(
        dirs.map(async ({name, path}) => {
          const found = await (query.trim() ? files(path) : changedFiles(path));

          // With several folders in a workspace, Werk names a file by its folder first.
          return dirs.length > 1 ? found.map(file => `${name}/${file}`) : found;
        }),
      );

      const all = each.flat();

      return query.trim() ? findFiles(all, query, 50) : all.slice(0, 50);
    },
    people,
  );

  rpc.handle(
    'openThread',
    payload => ctx.ui.openThread(text(payload, 'id')),
    people,
  );

  rpc.handle(
    'openFile',
    payload => ctx.ui.openFile(text(payload, 'path')),
    people,
  );

  // Written in the new thread's message box; nothing is sent.
  rpc.handle(
    'draft',
    payload => {
      const threadId = text(payload, 'thread');
      // A page whose thread hasn't started has no id yet, but a key: `new:<workspace>:<place>`.
      const unsent = /^new:([^:]+):/.exec(threadId)?.[1];

      return ctx.threads.draft({
        prompt: text(payload, 'prompt'),
        ...(unsent ? {workspaceId: unsent} : threadId ? {threadId} : {}),
      });
    },
    people,
  );
}

export default {onStart: start} satisfies HostModDefinition;
