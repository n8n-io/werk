/**
 * Tells a turn's end from the end of the work. Usually they're the same, and `finished` runs as soon as a turn ends. A
 * thread that carries on by itself after a turn is held, so the user, its hooks, the board and the bots hear about it
 * once, when the work is over, rather than after every turn.
 */
export class WorkEnd {
  private readonly held = new Set<string>();
  /** Threads with a finished turn that nobody has been told about. */
  private readonly untold = new Set<string>();

  constructor(private readonly finished: (threadId: string) => void) {}

  /** A turn ended by itself, not by the user stopping it. */
  turnFinished(threadId: string): void {
    if (this.held.has(threadId)) this.untold.add(threadId);
    else this.tell(threadId);
  }

  /** The thread will carry on by itself after its turns. Holding it again changes nothing. */
  hold(threadId: string): void {
    this.held.add(threadId);
  }

  /**
   * The work is over: what its turns left untold is told now, once. No status change follows as it does after a turn,
   * so the caller pushes the workspace.
   */
  release(threadId: string): void {
    if (this.held.delete(threadId) && this.untold.has(threadId))
      this.tell(threadId);
  }

  /** The user stopped the work. What its turns left untold is told if it goes on, with the end of that. */
  drop(threadId: string): void {
    this.held.delete(threadId);
  }

  /** The thread is gone: there's nothing to tell any more. */
  forget(threadId: string): void {
    this.held.delete(threadId);
    this.untold.delete(threadId);
  }

  private tell(threadId: string): void {
    this.untold.delete(threadId);
    this.finished(threadId);
  }
}
