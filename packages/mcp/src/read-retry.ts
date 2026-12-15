import {setTimeout as wait} from 'node:timers/promises';

import type {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPError} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import type {Connection} from './manager.ts';

const TEMPORARY = new Set([408, 429, 502, 503, 504]);
const BACKOFF_MS = [200, 400];
const MAX_DELAY_MS = 1_000;
const MAX_EXTRA_READS = 3;

// Calls in one turn share an abort signal. Reserve a retry before the wait so
// parallel calls cannot each spend the last retry.
const retries = new WeakMap<AbortSignal, number>();

export class TemporaryToolError extends StreamableHTTPError {
  constructor(
    status: number,
    message: string,
    readonly retryAfter: string | null,
  ) {
    super(status, `Error POSTing to endpoint: ${message}`);
  }
}

/** Keep the delay on this request before the transport discards the headers. */
export function checkToolResponse(
  res: Response,
  body: unknown,
  message: string,
): void {
  if (!TEMPORARY.has(res.status) || typeof body !== 'string') return;
  let method: unknown;

  try {
    method = JSON.parse(body)?.method;
  } catch {
    // OAuth and other requests can use a different format.
    return;
  }

  if (method === 'tools/call') {
    throw new TemporaryToolError(
      res.status,
      message,
      res.headers.get('retry-after'),
    );
  }
}

function delayFor(
  error: TemporaryToolError,
  backoff: number,
): number | undefined {
  const value = error.retryAfter;
  if (value === null) return error.code === 429 ? undefined : backoff;
  // Accept whole seconds or a UTC HTTP date. Never shorten a long delay.
  let delay: number;
  if (/^\d+$/.test(value)) delay = Number(value) * 1000;
  else if (value.endsWith(' GMT')) delay = Date.parse(value) - Date.now();
  else return;

  if (!Number.isFinite(delay) || delay > MAX_DELAY_MS) return;

  return Math.max(delay, backoff);
}

/** Retry only the failed read, with the same client and the original approval. */
export async function withReadRetries<T>(
  conn: Connection,
  client: Client,
  tool: string,
  signal: AbortSignal | undefined,
  invoke: (client: Client) => Promise<T>,
  steered?: () => boolean,
): Promise<T> {
  const canRetry = (): boolean => {
    const hints = conn.tools.find(t => t.name === tool)?.annotations;

    return (
      hints?.readOnlyHint === true &&
      !hints.destructiveHint &&
      conn.state === 'connected' &&
      conn.client === client &&
      (!conn.current || conn.current() === conn) &&
      !steered?.()
    );
  };

  for (const backoff of BACKOFF_MS) {
    try {
      return await invoke(client);
    } catch (error) {
      if (!(error instanceof TemporaryToolError) || !canRetry()) throw error;

      const delay = delayFor(error, backoff);
      const used = signal ? (retries.get(signal) ?? 0) : 0;
      if (delay === undefined || used >= MAX_EXTRA_READS) throw error;

      if (signal) {
        signal.throwIfAborted();
        retries.set(signal, used + 1);
      }

      await wait(delay, undefined, {signal});
      if (!canRetry()) throw error;
    }
  }

  return invoke(client);
}
