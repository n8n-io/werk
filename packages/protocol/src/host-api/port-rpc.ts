import {hostErrorInfo, type HostErrorInfo, rebuildHostError} from './errors.ts';

/**
 * Calls and pushes over a message port, for the desktop app's processes: the window and Electron main talk to the
 * server process this way (`apps/desktop/src/server`). Messages are structured-cloned, so bytes, dates and maps cross
 * as they are; nothing here is JSON.
 */

export type RpcMessage =
  | {t: 'call'; id: number; name: string; args: unknown[]}
  | {
      t: 'reply';
      id: number;
      value?: unknown;
      error?: string;
      /** What `error` is, when the handler threw a `HostError`. */
      errorInfo?: HostErrorInfo;
    }
  | {t: 'push'; name: string; payload: unknown};

/** One end of a port, whatever kind it is (a DOM `MessagePort`, Electron's `MessagePortMain`, a utility process). */
export interface RpcPort {
  post(message: RpcMessage): void;
}

/** Answers a call; may return a promise. Unknown names should throw. */
export type RpcHandler = (name: string, args: unknown[]) => unknown;

export function isRpcMessage(data: unknown): data is RpcMessage {
  const t = (data as {t?: unknown} | null)?.t;

  return t === 'call' || t === 'reply' || t === 'push';
}

/** Said when a call is cut off because the other end went away (it crashed, quit or was replaced). */
export const RPC_CLOSED = 'The app’s server stopped before answering.';

/**
 * One side of a conversation over a port: makes calls and waits for their replies, answers the other side's calls with
 * `handler`, and hands its pushes to `onPush`. Feed it every message that arrives with `receive`.
 */
export class RpcPeer {
  private next = 1;
  private readonly pending = new Map<
    number,
    {resolve: (v: unknown) => void; reject: (e: Error) => void}
  >();
  private closed = false;

  constructor(
    private readonly port: RpcPort,
    private readonly handler: RpcHandler = name => {
      throw new Error(`Unknown call: ${name}.`);
    },
    private readonly onPush: (
      name: string,
      payload: unknown,
    ) => void = () => {},
  ) {}

  call(name: string, args: unknown[] = []): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error(RPC_CLOSED));
    const id = this.next++;

    return new Promise((resolve, reject) => {
      this.pending.set(id, {resolve, reject});
      this.port.post({t: 'call', id, name, args});
    });
  }

  push(name: string, payload: unknown): void {
    if (!this.closed) this.port.post({t: 'push', name, payload});
  }

  /** Handles one message from the other side; anything that isn't one of ours is ignored. */
  receive(data: unknown): void {
    if (!isRpcMessage(data) || this.closed) return;

    if (data.t === 'push') {
      this.onPush(data.name, data.payload);

      return;
    }

    if (data.t === 'reply') {
      const waiting = this.pending.get(data.id);
      if (!waiting) return;
      this.pending.delete(data.id);
      if (data.error !== undefined)
        waiting.reject(rebuildHostError(data.error, data.errorInfo));
      else waiting.resolve(data.value);

      return;
    }

    const {id, name, args} = data;
    let result: unknown;

    try {
      result = this.handler(name, args);
    } catch (err) {
      this.reply(id, undefined, err);

      return;
    }

    Promise.resolve(result).then(
      value => this.reply(id, value),
      err => this.reply(id, undefined, err),
    );
  }

  /** Fails every call still waiting, and any made later. */
  close(reason = RPC_CLOSED): void {
    if (this.closed) return;
    this.closed = true;
    for (const {reject} of this.pending.values()) reject(new Error(reason));
    this.pending.clear();
  }

  /** Calls still waiting for a reply. */
  get waiting(): number {
    return this.pending.size;
  }

  private reply(id: number, value: unknown, err?: unknown): void {
    if (this.closed) return;

    if (err === undefined) {
      this.port.post({t: 'reply', id, value});

      return;
    }

    const errorInfo = hostErrorInfo(err);
    this.port.post({
      t: 'reply',
      id,
      error: err instanceof Error ? err.message : String(err),
      ...(errorInfo && {errorInfo}),
    });
  }
}
