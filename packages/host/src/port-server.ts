import {RpcPeer, type RpcPort} from '@n8n-werk/protocol/host-api/port-rpc';

import type {Dispatcher} from './dispatcher';
import {subscribeBatched} from './event-batcher';
import type {HostEvents} from './events';

/** A window connected to the host over a message port, as `servePort` serves it. */
export interface PortClient {
  /** Hand every message from the port here. */
  receive(data: unknown): void;
  /** Stops pushing to it and fails what it still waits on; call when the port closes. */
  close(): void;
}

/**
 * Serves one window over a message port: its calls go to `dispatcher`, and the host's pushes come back batched per
 * frame, with streamed events only for `openThread` (the thread the window shows) and the threads it `follows`.
 * Session events arrive as one `event` push holding an array, which the preload hands out one by one.
 */
export function servePort(
  port: RpcPort,
  dispatcher: Pick<Dispatcher, 'call'>,
  events: HostEvents,
  openThread?: () => string | null | undefined,
  follows?: (threadId: string) => boolean,
): PortClient {
  const peer = new RpcPeer(port, (name, args) => dispatcher.call(name, args));
  const unsubscribe = subscribeBatched(
    events,
    {
      events: batch => peer.push('event', batch),
      push: (name, payload) => peer.push(name, payload),
    },
    openThread,
    follows,
  );

  return {
    receive: data => peer.receive(data),
    close() {
      unsubscribe();
      peer.close();
    },
  };
}
