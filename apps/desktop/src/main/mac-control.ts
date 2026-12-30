import {type ChildProcessWithoutNullStreams, spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {createInterface} from 'node:readline';

import type {
  MacControlInput,
  MacControlReply,
} from '@n8n-werk/protocol/host-api/ipc';
import {app, BrowserWindow} from 'electron';

const ANSWER_MS = 45_000;
/** The helper goes away when voice hasn't needed it for a while. */
const IDLE_MS = 5 * 60_000;

interface Waiting {
  resolve: (reply: MacControlReply) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

let helper: ChildProcessWithoutNullStreams | null = null;
let idle: NodeJS.Timeout | undefined;
let nextId = 1;
const waiting = new Map<number, Waiting>();

function helperPath(): string {
  const root = app.isPackaged
    ? join(process.resourcesPath, 'mac-control')
    : join(app.getAppPath(), 'native', 'mac-control', 'dist');

  return join(root, 'n8n Werk Control.app', 'Contents', 'MacOS', 'MacControl');
}

function start(): ChildProcessWithoutNullStreams {
  const path = helperPath();

  if (!existsSync(path)) {
    throw new Error(
      app.isPackaged
        ? 'n8n Werk Control is missing from this copy of the app. Reinstall n8n Werk.'
        : 'n8n Werk Control is not built. Run pnpm --filter @n8n-werk/desktop build:mac-control.',
    );
  }

  const child = spawn(path, [], {stdio: 'pipe'});
  let problem = '';

  child.stderr.on('data', (chunk: Buffer) => {
    problem = `${problem}${chunk.toString()}`.slice(-500);
  });

  createInterface({input: child.stdout}).on('line', line => {
    const reply = JSON.parse(line) as MacControlReply & {id: number};
    const entry = waiting.get(reply.id);
    if (!entry) return;
    waiting.delete(reply.id);
    clearTimeout(entry.timer);
    entry.resolve(reply);
  });

  const gone = (why: string): void => {
    if (helper === child) helper = null;

    for (const [id, entry] of waiting) {
      waiting.delete(id);
      clearTimeout(entry.timer);
      entry.reject(new Error(`n8n Werk Control stopped. ${why}`.trim()));
    }
  };

  child.on('error', err => gone(err.message));
  child.on('exit', () => gone(problem.trim()));
  child.stdin.on('error', () => {});

  return child;
}

/** Sends one call to the helper that uses other apps, starting it when needed. */
export function macControl(input: MacControlInput): Promise<MacControlReply> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({
      ok: false,
      note: 'Working in other apps needs n8n Werk on a Mac.',
      changed: false,
      stopped: false,
    });
  }

  // Behind another app the window's timers would run once a second, and the work with them.
  if (input.method === 'start' || input.method === 'finish') {
    for (const window of BrowserWindow.getAllWindows()) {
      window.webContents.setBackgroundThrottling(input.method === 'finish');
    }
  }

  helper ??= start();
  const child = helper;
  const id = nextId++;
  clearTimeout(idle);
  idle = setTimeout(() => child.kill(), IDLE_MS);
  idle.unref();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error('The other app did not answer in time.'));
      child.kill();
    }, ANSWER_MS);

    waiting.set(id, {resolve, reject, timer});
    child.stdin.write(`${JSON.stringify({id, ...input})}\n`);
  });
}
