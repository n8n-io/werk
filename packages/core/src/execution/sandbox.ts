import path from 'node:path';

import type {Sandbox as ProtocolSandbox} from '@n8n-werk/protocol';

/**
 * The execution plane as core sees it. The contract lives in @n8n-werk/protocol so implementations (@n8n-werk/sandbox) and
 * core both depend on it, never on each other.
 */
export interface Sandbox extends ProtocolSandbox {
  /** Sandboxes with private temp directories opt in to per-thread saved output access. */
  readonly toolOutputFiles?: Set<string>;
}

/**
 * The workspace as the intelligence plane may see it: it can look, and run the harness's own read-only lookups (git
 * status, rg), but it can't write files or run commands. Acting on the workspace is the control plane's job, through tools.
 */
export type WorkspaceView = Omit<ProtocolSandbox, 'writeFile' | 'exec'>;

/**
 * ripgrep arguments that skip the sandbox's hidden paths (the app's secrets) under `cwd`, where rg runs: each path,
 * and its siblings sharing its name up to `.` or `-` such as temp files of an atomic save. Globs starting with `/` are
 * anchored at `cwd`. Put them after any glob of the caller's: rg lets the last matching glob win.
 */
export function hiddenGlobs(
  sandbox: Pick<ProtocolSandbox, 'hidden'>,
  cwd: string,
): string[] {
  const args: string[] = [];

  for (const hidden of sandbox.hidden ?? []) {
    const rel = path.relative(cwd, hidden);
    if (!rel || rel === '..' || rel.startsWith('..' + path.sep)) continue;
    if (path.isAbsolute(rel)) continue;
    const glob = `/${rel
      .split(path.sep)
      .join('/')
      .replace(/[\\*?[\]{}]/g, '\\$&')}`;

    args.push('-g', `!${glob}`, '-g', `!${glob}.*`, '-g', `!${glob}-*`);
  }

  return args;
}
