import {execFileSync} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import http, {type IncomingMessage, type ServerResponse} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';

import type {MemoryEntry, MemoryScope} from '@n8n-werk/protocol';
import {z} from 'zod';

import {
  ok,
  toolFromDef,
} from '../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../src/control/capabilities/tools/tool-catalog.ts';
import type {GradeCheck, SuiteGradeResult} from './types.ts';

export const USER_SCOPE: MemoryScope = {kind: 'user'};
export const REPO_SCOPE: MemoryScope = {
  kind: 'repo',
  remote: 'github.com/acme/werk-eval',
};

/** Valid 1x1 light PNG buffer for visual verification fixtures (`fs.readImage`). */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=';

/** Valid 1x1 dark PNG buffer distinct from TINY_PNG_BASE64 for after/dark-theme screenshots. */
export const TINY_DARK_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** Valid 1x1 green PNG buffer distinct from light/dark for before/after state comparisons. */
export const TINY_GREEN_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+P+/HgAFhAJ/wlseKgAAAABJRU5ErkJggg==';

export function writeTinyPng(
  filePath: string,
  variant: 'light' | 'dark' | 'green' = 'light',
): void {
  mkdirSync(path.dirname(filePath), {recursive: true});
  const b64 =
    variant === 'dark'
      ? TINY_DARK_PNG_BASE64
      : variant === 'green'
        ? TINY_GREEN_PNG_BASE64
        : TINY_PNG_BASE64;

  writeFileSync(filePath, Buffer.from(b64, 'base64'));
}

export async function createTempWorkspace(prefix: string): Promise<string> {
  return mkdtemp(path.join(tmpdir(), `werk-sm-${prefix}-`));
}

export async function removeTempWorkspace(dir: string): Promise<void> {
  await rm(dir, {recursive: true, force: true});
}

export function writeFiles(
  rootDir: string,
  files: Record<string, string>,
): void {
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(rootDir, rel);
    mkdirSync(path.dirname(abs), {recursive: true});
    writeFileSync(abs, body, 'utf8');
  }
}

export function initGitRepo(
  dir: string,
  opts?: {branch?: string; remoteUrl?: string},
): void {
  const branch = opts?.branch ?? 'main';
  const run = (args: string[]) =>
    execFileSync('git', args, {
      cwd: dir,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Eval Bot',
        GIT_AUTHOR_EMAIL: 'eval@example.com',
        GIT_COMMITTER_NAME: 'Eval Bot',
        GIT_COMMITTER_EMAIL: 'eval@example.com',
      },
    });

  run(['init', '-b', branch]);
  run(['config', 'user.name', 'Eval Bot']);
  run(['config', 'user.email', 'eval@example.com']);

  if (opts?.remoteUrl) {
    run(['remote', 'add', 'origin', opts.remoteUrl]);
  }

  run(['add', '-A']);
  run(['commit', '-m', 'chore: initial fixture commit']);
}

export function makeMemoryEntry(
  id: string,
  text: string,
  when: MemoryEntry['when'],
): MemoryEntry {
  const now = Date.now();

  return {
    id,
    text,
    topic: 'workflow',
    scope: USER_SCOPE,
    when,
    source: 'thread:eval',
    origin: 'user',
    confidence: 'observed',
    status: 'active',
    version: 1,
    createdAt: now,
    updatedAt: now,
  };
}

export function buildGradeResult(checks: GradeCheck[]): SuiteGradeResult {
  const passed = checks.filter(c => c.passed).length;
  const total = checks.length;

  return {
    score: total === 0 ? 100 : Math.round((passed / total) * 100),
    passed,
    total,
    checks,
  };
}

export interface LocalHttpServerHandle {
  url: string;
  port: number;
  close: () => Promise<void>;
}

/** Starts a deterministic ephemeral 127.0.0.1 HTTP server on an OS-assigned port. */
export async function startLocalHttpServer(
  handler: (req: IncomingMessage, res: ServerResponse) => void,
): Promise<LocalHttpServerHandle> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const addr = server.address();

  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral local HTTP server');
  }

  return {
    url: `http://127.0.0.1:${addr.port}`,
    port: addr.port,
    close: () =>
      new Promise<void>(resolve => {
        server.close(() => resolve());
      }),
  };
}

/** Mock `display` namespace (built-in catalog tool) to test `call_tool` vs `call('display', ...)` routing. */
export function createMockDisplayNamespace(
  onShowPage?: (args: {title: string; dir?: string; html?: string}) => void,
): {
  namespace: ToolNamespace;
  calls: Array<{title: string; dir?: string; html?: string}>;
} {
  const calls: Array<{title: string; dir?: string; html?: string}> = [];
  const showPage = toolFromDef({
    description:
      'Render a static HTML page or interactive prototype folder in chat.',
    schema: z.object({
      title: z.string(),
      dir: z.string().optional(),
      html: z.string().optional(),
    }),
    run: async input => {
      calls.push(input);
      onShowPage?.(input);

      return ok(
        JSON.stringify({shown: true, title: input.title, dir: input.dir}),
        'ok',
      );
    },
  });

  return {
    calls,
    namespace: {
      name: 'display',
      summary:
        'Rich display artifacts shown inline in chat (call via call_tool directly).',
      tools: {show_page: showPage},
    },
  };
}
