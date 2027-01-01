import type {ViewStateEntries} from '@n8n-werk/protocol/host-api/view-state';

import {host} from './host';

/**
 * Changes to the entries of one view-state map on their way to the host. One call at a time: two over HTTP can arrive
 * in either order, and a draft's text would come back after its removal.
 */
export class ViewStateQueue {
  private waiting: ViewStateEntries = {};
  private sending: ViewStateEntries | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly key: string) {}

  /** What was changed here and the host may not have yet. */
  get unsaved(): ViewStateEntries {
    return {...this.sending, ...this.waiting};
  }

  /** Sends `changes` once none were added for `delay` ms. */
  add(changes: ViewStateEntries, delay: number): void {
    this.waiting = {...this.waiting, ...changes};
    clearTimeout(this.timer);

    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.send();
    }, delay);
  }

  /** Sends what's waiting, after the call under way if there is one. What fails waits for the next send. */
  async send(): Promise<void> {
    if (this.sending || Object.keys(this.waiting).length === 0) return;
    const batch = this.waiting;
    this.sending = batch;
    this.waiting = {};

    try {
      await host.updateViewState(this.key, batch);
    } catch (error) {
      console.error(`Couldn't keep ${this.key}:`, error);
      this.waiting = {...batch, ...this.waiting};

      return;
    } finally {
      this.sending = undefined;
    }

    // Changed during the call: sent now, unless its own delay is still running.
    if (!this.timer) void this.send();
  }

  /** Posts everything unsaved without waiting for its turn, as the page is going. */
  flush(): void {
    const {unsaved} = this;
    if (Object.keys(unsaved).length === 0) return;
    void host.updateViewState(this.key, unsaved).catch(() => {});
  }
}
