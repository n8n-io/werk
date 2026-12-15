import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import {hostname} from 'node:os';
import {promisify} from 'node:util';
import {gzip} from 'node:zlib';

import {shell} from 'electron';

export const gzipAsync = promisify(gzip);

const SIGN_IN_TIMEOUT_MS = 3 * 60 * 1000;

export class SignInCancelledError extends Error {
  readonly byUser: boolean;

  constructor(byUser = false) {
    super('Sign-in cancelled.');
    this.name = 'SignInCancelledError';
    this.byUser = byUser;
  }
}

export function base64url(buf: Buffer): string {
  return buf
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Retries transient network/5xx errors with exponential backoff (up to `attempts` tries). */
export async function withRetry<T>(
  fn: () => Promise<T>,
  attempts = 3,
  signal?: AbortSignal,
): Promise<T> {
  let lastErr: unknown;

  for (let i = 0; i < attempts; i++) {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || i + 1 >= attempts) break;

      await new Promise<void>(resolve => {
        const timer = setTimeout(resolve, 400 * 2 ** i);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(timer);
            resolve();
          },
          {once: true},
        );
      });
    }
  }

  throw lastErr;
}

/** Runs `worker` across `items` with at most `limit` concurrent promises. */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;

  const workers = Array.from(
    {length: Math.min(limit, items.length)},
    async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        await worker(items[idx]!);
      }
    },
  );

  await Promise.all(workers);
}

export function readGhToken(): Promise<string | null> {
  return new Promise(resolve => {
    execFile('gh', ['auth', 'token'], {timeout: 5_000}, (err, stdout) => {
      if (err) {
        resolve(null);

        return;
      }

      const token = stdout.trim();
      resolve(token || null);
    });
  });
}

/** Spins up a one-shot loopback HTTP server on 127.0.0.1, opens `/auth/start` in the system browser, and awaits `?code=`. */
export function runLoopbackAuth(
  base: string,
  challenge: string,
  onCancelHandle: (
    handle: {cancel: (byUser?: boolean) => void} | undefined,
  ) => void,
): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      onCancelHandle(undefined);
      server.close();
      fn();
    };

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (url.pathname !== '/callback') {
        res.writeHead(404);
        res.end();

        return;
      }

      const code = url.searchParams.get('code');
      const err = url.searchParams.get('error');

      res.writeHead(200, {'content-type': 'text/html; charset=utf-8'});
      res.end(
        `<!doctype html><meta charset="utf-8"><title>n8n Loop</title>
          <body style="font:15px/1.5 -apple-system,system-ui,sans-serif;padding:48px;color:#111;background:#fafafa">
            <h2>${code ? 'Signed in to n8n Loop' : 'Sign-in cancelled'}</h2>
            <p>${code ? 'You can close this tab and return to n8n Loop.' : (err ?? 'No code received.')}</p>
          </body>`,
      );

      if (code) finish(() => resolve(code));
      else
        finish(() =>
          reject(new Error(err || 'Sign-in did not return a code.')),
        );
    });

    const timer = setTimeout(() => {
      finish(() => reject(new Error('Sign-in timed out.')));
    }, SIGN_IN_TIMEOUT_MS);

    onCancelHandle({
      cancel: byUser => finish(() => reject(new SignInCancelledError(byUser))),
    });

    server.on('error', err => finish(() => reject(err)));

    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();

      if (!addr || typeof addr === 'string') {
        finish(() => reject(new Error("Couldn't open loopback callback.")));

        return;
      }

      const redirect = `http://127.0.0.1:${addr.port}/callback`;
      const device = `Desktop (${hostname()})`;
      const startUrl = `${base}/auth/start?${new URLSearchParams({
        redirect,
        challenge,
        device,
      })}`;

      void shell.openExternal(startUrl).catch(err => {
        finish(() => reject(err));
      });
    });
  });
}
