import path from 'node:path';

import {z} from 'zod';

import type {Sandbox} from '../../../execution/sandbox.ts';
import {toolFromDef, ok} from './define-tool.ts';

const DEFAULT_LIST_LIMIT = 500;
const MAX_LIST_LIMIT = 2000;
/** Safety cap for the non-rg filesystem walk fallback so huge trees don't OOM, while keeping sorting complete for normal repos. */
const MAX_WALK_ENTRIES = 50_000;
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.turbo',
  '.next',
]);

export const listFiles = toolFromDef({
  description:
    "List files in the workspace, respecting .gitignore. Optionally filter with a glob like '**/*.ts', and paginate with offset/limit.",
  readOnly: true,
  concurrent: true,
  schema: z.object({
    path: z
      .string()
      .optional()
      .describe('Directory in the workspace (default: the workspace root)'),
    glob: z.string().optional(),
    max_depth: z
      .number()
      .int()
      .min(1)
      .optional()
      .describe(
        'Maximum directory depth to traverse (1 = immediate children only)',
      ),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Number of entries to skip (0-based, default: 0)'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(MAX_LIST_LIMIT)
      .optional()
      .describe(
        `Maximum number of entries to return (default: ${DEFAULT_LIST_LIMIT})`,
      ),
  }),
  paths: ({path: dir}) => (dir ? [dir] : []),
  async run(
    {path: dir = '.', glob, max_depth, offset = 0, limit = DEFAULT_LIST_LIMIT},
    {sandbox, signal},
  ) {
    const locations = sandbox.locate(dir);
    const files: string[] = [];

    for (const {mount, abs} of locations) {
      const rel = path.relative(mount.path, abs);
      const includeIgnored =
        rel !== '' && !rel.startsWith('..') && /(?:^|[/\\])\.[^./\\]/.test(rel);

      const found = await filesIn(sandbox, abs, glob, signal, {
        maxDepth: max_depth,
        includeIgnored,
      });

      files.push(
        ...(locations.length > 1
          ? found.map(f => `${mount.name}/${f}`)
          : found),
      );
    }

    const total = files.length;
    if (total === 0) return ok('(no files)', `Listed 0 files in ${dir}`);

    const shown = files.slice(offset, offset + limit);

    if (shown.length === 0) {
      return ok(
        `(no files at offset ${offset}; ${total} total files)`,
        `Listed 0 of ${total} files in ${dir}`,
      );
    }

    const end = offset + shown.length;
    const remaining = total - end;
    const footer =
      remaining > 0
        ? `\n\n[Showing ${offset + 1}-${end} of ${total} files (${remaining} more). Pass offset=${end} to continue, or filter with path/glob.]`
        : offset > 0
          ? `\n\n[Showing ${offset + 1}-${end} of ${total} files.]`
          : '';

    return ok(shown.join('\n') + footer, `Listed ${total} files in ${dir}`);
  },
});

async function filesIn(
  sandbox: Sandbox,
  dir: string,
  glob: string | undefined,
  signal: AbortSignal,
  opts?: {maxDepth?: number; includeIgnored?: boolean},
): Promise<string[]> {
  const args = [
    '--files',
    '--hidden',
    ...(opts?.includeIgnored ? ['--no-ignore', '-g', '!node_modules'] : []),
    ...(opts?.maxDepth !== undefined
      ? ['--max-depth', String(opts.maxDepth)]
      : []),
    '-g',
    '!.git',
    ...(glob ? ['-g', glob] : []),
  ];

  let r: Awaited<ReturnType<Sandbox['run']>>;

  try {
    r = await sandbox.run('rg', args, {cwd: dir, signal});
  } catch (err) {
    if ((err as {code?: unknown}).code === 'ENOENT')
      return walk(sandbox, dir, glob, opts?.maxDepth);
    throw err;
  }

  // rg exits 1 when nothing matches.
  if (r.exitCode === 1) return [];
  if (r.exitCode !== 0)
    throw new Error(
      r.stderr.trim() || `ripgrep exited with code ${r.exitCode}`,
    );

  return r.stdout.split('\n').filter(Boolean).sort();
}

async function walk(
  sandbox: Sandbox,
  root: string,
  glob?: string,
  maxDepth?: number,
): Promise<string[]> {
  const re = glob ? globToRegExp(glob) : null;
  const out: string[] = [];

  const visit = async (dir: string, depth: number) => {
    for (const entry of await sandbox.readDir(dir)) {
      if (out.length >= MAX_WALK_ENTRIES) return;
      const abs = path.join(dir, entry.name);

      if (entry.dir) {
        if (
          !IGNORED_DIRS.has(entry.name) &&
          (maxDepth === undefined || depth < maxDepth)
        ) {
          await visit(abs, depth + 1);
        }
      } else {
        const rel = path.relative(root, abs).split(path.sep).join('/');
        if (!re || re.test(rel)) out.push(rel);
      }
    }
  };

  await visit(root, 1);

  return out.sort();
}

function globToRegExp(glob: string): RegExp {
  const src = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\uE000')
    .replace(/\*\*/g, '.*')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\uE000/g, '(?:.*/)?');

  return new RegExp(glob.includes('/') ? `^${src}$` : `(?:^|/)${src}$`);
}
