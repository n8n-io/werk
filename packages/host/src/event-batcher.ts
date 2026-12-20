import type {CoreEvent} from '@n8n-werk/protocol';
import type {Pushes} from '@n8n-werk/protocol/host-api/ipc';

import type {HostEvents, PushName} from './events';

/** Events that arrive many times a second while a reply or a tool streams. */
const STREAMED = new Set<CoreEvent['type']>(['assistant.delta', 'tool.output']);

/** How long streamed events wait to go out together: about one frame. */
const BATCH_MS = 16;

/**
 * Sends session events to a client in batches instead of one message per token. Streamed events wait up to a frame;
 * anything else of the open thread flushes what's waiting and goes at once, so order is kept and status changes aren't
 * late. Other threads' events wait for the frame too: with many agents running, their tool and approval events would
 * otherwise cut the open thread's batch short again and again.
 * Streamed events of threads the client isn't showing (or following, see `follows`) are dropped: the renderer ignores
 * them, and loads the thread's whole log (or fetches the gap by seq) when it's opened.
 */
export class EventBatcher {
  private pending: CoreEvent[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly send: (events: CoreEvent[]) => void,
    /** Without it every thread counts as open: nothing is dropped. */
    private readonly openThread?: () => string | null | undefined,
    /** Threads the client follows besides the open one, e.g. those a `loop` on host.sock works in. */
    private readonly follows?: (threadId: string) => boolean,
  ) {}

  push(event: CoreEvent): void {
    const streamed = STREAMED.has(event.type);
    const open =
      !this.openThread ||
      event.sessionId === this.openThread() ||
      !!this.follows?.(event.sessionId);

    if (streamed && !open) return;
    this.pending.push(event);

    if (!streamed && open) this.flush();
    else this.timer ??= setTimeout(() => this.flush(), BATCH_MS);
  }

  flush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (!this.pending.length) return;
    const events = this.pending;
    this.pending = [];
    this.send(events);
  }

  /** Drops what's waiting, for a client that went away. */
  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.pending = [];
  }
}

/** A client of the host's pushes that takes session events in batches. */
export interface BatchedClient {
  /** Session events, several at once, in order. */
  events(batch: CoreEvent[]): void;
  /** Every other push, one at a time. */
  push<K extends PushName>(name: K, payload: Pushes[K]): void;
}

/**
 * Subscribes one client to the host's pushes, with its session events batched per frame (see `EventBatcher`). Every
 * transport does this per connection: the window, a server-sent events stream, the server process's port.
 */
export function subscribeBatched(
  events: HostEvents,
  client: BatchedClient,
  openThread?: () => string | null | undefined,
  follows?: (threadId: string) => boolean,
): () => void {
  const batcher = new EventBatcher(
    batch => client.events(batch),
    openThread,
    follows,
  );

  const unsubscribe = events.subscribe((name, payload) => {
    if (name === 'event') batcher.push(payload as Pushes['event']);
    // A shell's output has no order to keep with session events, so it doesn't cut their frame short.
    else if (name === 'terminalData') client.push(name, payload);
    else {
      // Keeps pushes in the order they happened.
      batcher.flush();
      client.push(name, payload);
    }
  });

  return () => {
    unsubscribe();
    batcher.dispose();
  };
}
