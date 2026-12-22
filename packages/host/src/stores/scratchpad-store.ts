import type {
  ScratchpadAppendEntryInput,
  ScratchpadEntry,
  ScratchpadPad,
  ScratchpadReadQuery,
  ScratchpadUpsertEntryInput,
  ScratchpadUpsertPadInput,
} from '@n8n-werk/protocol';

import type {ScratchpadStorage} from '../data/scratchpad-storage';

/** Default interval between periodic background expiry prunes (15 minutes). */
const DEFAULT_SCRATCHPAD_PRUNE_INTERVAL_MS = 15 * 60 * 1000;

/**
 * Host store for shared scratchpads / ledgers.
 * Delegates persistence to `Storage.scratchpad` (Postgres/PGlite tables or file/memory backend),
 * prunes expired entries automatically, and notifies subscribers (`scratchpadChanged`) after mutations.
 */
export class ScratchpadStore {
  private pruneTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly backend: ScratchpadStorage,
    private readonly onChanged?: (padId?: string) => void,
  ) {}

  /** Prunes expired entries immediately and starts a periodic cleanup timer. */
  start(intervalMs = DEFAULT_SCRATCHPAD_PRUNE_INTERVAL_MS): void {
    this.stop();

    const runPrune = () => {
      void this.pruneExpired().catch(err =>
        console.error('Scratchpad prune failed:', err),
      );
    };

    runPrune();
    this.pruneTimer = setInterval(runPrune, intervalMs);
    this.pruneTimer.unref();
  }

  /** Stops the periodic cleanup timer. */
  stop(): void {
    if (this.pruneTimer) {
      clearInterval(this.pruneTimer);
      this.pruneTimer = null;
    }
  }

  async pruneExpired(now?: number): Promise<number> {
    const pruned = await this.backend.pruneExpired(now);
    if (pruned > 0) this.onChanged?.();

    return pruned;
  }

  listPads(now?: number): Promise<ScratchpadPad[]> {
    return this.backend.listPads(now);
  }

  getPad(id: string, now?: number): Promise<ScratchpadPad | null> {
    return this.backend.getPad(id, now);
  }

  async upsertPad(
    input: ScratchpadUpsertPadInput,
    now?: number,
  ): Promise<ScratchpadPad> {
    const pad = await this.backend.upsertPad(input, now);
    this.onChanged?.(pad.id);

    return pad;
  }

  async deletePad(id: string): Promise<boolean> {
    const deleted = await this.backend.deletePad(id);
    if (deleted) this.onChanged?.(id);

    return deleted;
  }

  readEntries(
    query: ScratchpadReadQuery,
    now?: number,
  ): Promise<ScratchpadEntry[]> {
    return this.backend.readEntries(query, now);
  }

  async upsertEntry(
    input: ScratchpadUpsertEntryInput,
    now?: number,
  ): Promise<ScratchpadEntry> {
    const entry = await this.backend.upsertEntry(input, now);
    this.onChanged?.(entry.padId);

    return entry;
  }

  async appendEntry(
    input: ScratchpadAppendEntryInput,
    now?: number,
  ): Promise<ScratchpadEntry> {
    const entry = await this.backend.appendEntry(input, now);
    this.onChanged?.(entry.padId);

    return entry;
  }

  async deleteEntry(padId: string, keyOrId: string): Promise<boolean> {
    const deleted = await this.backend.deleteEntry(padId, keyOrId);
    if (deleted) this.onChanged?.(padId);

    return deleted;
  }
}
