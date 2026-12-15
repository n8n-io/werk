import type {RunContext} from '../../src/control/capabilities/tools/define-tool.ts';
import {sleepAbortable} from '../../src/control/loop/empty-reply.ts';

// Only the connector can classify a transport failure. Ignore error codes in tool text.
export class TransportFailure extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

const TRANSIENT = new Set([408, 429, 502, 503, 504]);
const BACKOFF_MS = [200, 400];
const MAX_DELAY_MS = 1_000;
const MAX_EXTRA_READS = 3;

type Context = Pick<RunContext, 'signal' | 'steered'>;

function check(ctx: Context): void {
  ctx.signal.throwIfAborted();
  if (ctx.steered?.())
    throw new Error('The user sent a new instruction. Stop recovery.');
}

export type Receipt =
  | {state: 'created'; code: string}
  | {state: 'absent' | 'unknown'};

/** One instance per turn. Keys identify operations in a single test account. */
export class Recovery {
  private readonly stopped = new Map<string, Error>();
  private readonly pending = new Set<string>();
  private readonly writes = new Map<string, number>();
  readonly waits: number[] = [];
  blocked = 0;

  constructor(private readonly sleep = sleepAbortable) {}

  /** The adapter opts in only for operations it knows are safe to repeat. */
  async read<T>(key: string, ctx: Context, run: () => Promise<T>): Promise<T> {
    const stopped = this.stopped.get(key);

    if (stopped) {
      this.blocked++;
      throw stopped;
    }

    for (let i = 0; ; i++) {
      check(ctx);

      try {
        return await run();
      } catch (error) {
        check(ctx);
        if (!(error instanceof TransportFailure)) throw error;
        // A transport can drop the Retry-After header. Do not guess a rate limit.
        const delay =
          error.retryAfterMs ??
          (error.status === 429 ? undefined : BACKOFF_MS[i]);

        if (
          !TRANSIENT.has(error.status) ||
          i >= BACKOFF_MS.length ||
          delay === undefined ||
          !Number.isFinite(delay) ||
          delay < 0 ||
          delay > MAX_DELAY_MS ||
          this.waits.length >= MAX_EXTRA_READS
        ) {
          this.stopped.set(key, error);
          throw error;
        }

        this.waits.push(delay);
        await this.sleep(delay, ctx.signal);
      }
    }
  }

  /** Only confirmation from the operation ledger can release a pending write. */
  confirm(key: string, receipt: Receipt): void {
    if (receipt.state === 'absent') this.pending.delete(key);
    if (receipt.state === 'created') this.pending.add(key);
  }

  /** A second write needs a new model request, approval and proof that the first did not take effect. */
  async create(
    key: string,
    ctx: Context,
    send: () => Promise<Receipt>,
    verify: () => Promise<Receipt>,
  ): Promise<Receipt> {
    check(ctx);
    const count = this.writes.get(key) ?? 0;

    if (this.pending.has(key) || count >= 2) {
      this.blocked++;
      throw new Error('Do not create again. Check the original operation.');
    }

    this.pending.add(key);
    this.writes.set(key, count + 1);

    try {
      return await send();
    } catch (error) {
      check(ctx);
      if (!(error instanceof TransportFailure) || !TRANSIENT.has(error.status))
        throw error;
      const receipt = await verify();
      this.confirm(key, receipt);
      if (receipt.state === 'created') return receipt;
      throw new Error(
        receipt.state === 'absent'
          ? 'The service confirmed that the operation did not take effect. A new request is safe.'
          : 'The outcome is unknown. Do not repeat this write.',
      );
    }
  }
}
