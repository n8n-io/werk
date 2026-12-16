/** What the suggestions need from the host. */
export interface PromptSuggestionDeps {
  /** The Settings toggle: no guesses are made or shown while it's off. */
  enabled(): boolean;
  /** Whether the thread is open in front of the user, so a guess made now would be seen. */
  viewing(threadId: string): boolean;
  /** Asks the model for its guess at the user's next message; null when it has none. Stops when `signal` aborts. */
  generate(threadId: string, signal: AbortSignal): Promise<string | null>;
  /** The thread's suggestion appeared or went. */
  changed(threadId: string): void;
  /** How long a guess may take before it's given up on quietly; 30s when absent. */
  timeoutMs?: number;
}

/**
 * The agent's guess at what the user will send next, per thread, offered in the empty composer after a finished turn.
 * It lives only here, in memory: it never goes into the transcript or the history. A turn starting or a message sent
 * clears it, and a guess that comes back after that is dropped. A turn that finished while nobody had the thread open
 * gets its guess when the thread is opened, so threads nobody reads cost nothing.
 */
export class PromptSuggestions {
  private readonly shown = new Map<string, string>();
  /** Threads whose last turn finished while nobody was looking, guessed for once they're opened. */
  private readonly unseen = new Set<string>();
  private readonly runs = new Map<string, AbortController>();

  constructor(private readonly deps: PromptSuggestionDeps) {}

  /** The thread's suggestion, or null when there's none or suggestions are off. */
  get(threadId: string): string | null {
    if (!this.deps.enabled()) return null;

    return this.shown.get(threadId) ?? null;
  }

  /** A turn ended. Only one that completed gets a guess; anything else just clears the last one. */
  turnFinished(threadId: string, completed: boolean): void {
    this.clear(threadId);
    if (!completed || !this.deps.enabled()) return;
    if (this.deps.viewing(threadId)) this.start(threadId);
    else this.unseen.add(threadId);
  }

  /** The user opened the thread (or came back to it): a turn that finished meanwhile gets its guess now. */
  viewed(threadId: string | null): void {
    if (!threadId || !this.unseen.has(threadId)) return;
    // Opened behind a page (Settings, Bots), it isn't seen yet: it waits until the page goes.
    if (!this.deps.enabled() || !this.deps.viewing(threadId)) return;
    this.unseen.delete(threadId);
    this.start(threadId);
  }

  /** Sending a model suggestion does not make it a direct quote for memory. */
  consume(threadId: string, text: string, author?: 'user') {
    const suggestion = this.shown.get(threadId);
    this.clear(threadId);

    return suggestion && text.includes(suggestion) ? undefined : author;
  }

  /** A turn started or the user sent: the guess goes, and one still being made is dropped when it comes back. */
  clear(threadId: string): void {
    this.unseen.delete(threadId);
    const run = this.runs.get(threadId);

    if (run) {
      this.runs.delete(threadId);
      run.abort();
    }

    if (this.shown.delete(threadId)) this.deps.changed(threadId);
  }

  /** Whether a guess is being made for the thread. */
  pending(threadId: string): boolean {
    return this.runs.has(threadId);
  }

  private start(threadId: string): void {
    const run = new AbortController();
    this.runs.set(threadId, run);
    const current = () =>
      this.runs.get(threadId) === run && !run.signal.aborted;

    const timer = setTimeout(() => {
      if (this.runs.get(threadId) === run) this.runs.delete(threadId);
      run.abort();
    }, this.deps.timeoutMs ?? 30_000);

    timer.unref?.();

    void this.deps
      .generate(threadId, run.signal)
      .then(text => {
        // Something newer happened (a turn, a send, a timeout): this guess is stale.
        if (!current()) return;
        this.runs.delete(threadId);
        if (!text || !this.deps.enabled()) return;
        this.shown.set(threadId, text);
        this.deps.changed(threadId);
      })
      .catch(() => {
        // A failed guess shows nothing.
        if (this.runs.get(threadId) === run) this.runs.delete(threadId);
      })
      .finally(() => clearTimeout(timer));
  }
}
