import type {Pushes} from '@n8n-werk/protocol/host-api/ipc';

export type PushName = keyof Pushes;

export type PushListener = <K extends PushName>(
  name: K,
  payload: Pushes[K],
) => void;

/**
 * What the host tells its clients: streamed agent events and changed views. Every transport subscribes; the desktop
 * window is one subscriber, a remote client another.
 */
export class HostEvents {
  private readonly listeners = new Set<PushListener>();

  push<K extends PushName>(name: K, payload: Pushes[K]): void {
    for (const listener of this.listeners) {
      try {
        listener(name, payload);
      } catch (err) {
        console.error(`A ${name} listener failed:`, err);
      }
    }
  }

  subscribe(listener: PushListener): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  /** Number of active push subscribers (e.g. open SSE streams or renderer windows). */
  get listenerCount(): number {
    return this.listeners.size;
  }
}
