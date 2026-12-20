import type {MemoryCall, MemoryModel} from '@n8n-werk/core';

import {documentStorage} from '../data/file-documents';
import type {DocumentStorage, EntryLog} from '../data/storage';

/** How many calls the log keeps: about a month at today's rate. It's cut back to this once it holds twice as many. */
const KEEP_CALLS = 5000;

/**
 * Every model call memory makes (Observer, Reflector, review, classifier, tidying), one line each in
 * `memory/calls.jsonl`: what for, on which model, how long, its tokens, and why it failed. What memory costs and how it
 * fails can then be read off the file, and `memory:replay` sums it.
 */
const CALLS = 'memory/calls.jsonl';

export class MemoryCallLog {
  private readonly logs: EntryLog;
  private lines = 0;
  private pendingWrite: Promise<void> = Promise.resolve();

  private constructor(
    /** The data folder, or the storage to keep the log in. */
    where: string | DocumentStorage,
  ) {
    this.logs = documentStorage(where).logs;
  }

  static async open(where: string | DocumentStorage): Promise<MemoryCallLog> {
    const log = new MemoryCallLog(where);
    log.lines = await log.compact();

    return log;
  }

  record(call: MemoryCall): void {
    const next = this.pendingWrite.then(async () => {
      try {
        await this.logs.append(CALLS, [call]);
        if (++this.lines > KEEP_CALLS * 2) this.lines = await this.compact();
      } catch (error) {
        console.warn('[memory] could not record a model call:', error);
      }
    });

    this.pendingWrite = next;
  }

  async flush(): Promise<void> {
    await this.pendingWrite;
  }

  /** The model, recording its calls here, after any recorder it already had. */
  tracking(model: MemoryModel): MemoryModel {
    const before = model.onCall;

    return {
      ...model,
      onCall: call => {
        before?.(call);
        this.record(call);
      },
    };
  }

  async calls(): Promise<MemoryCall[]> {
    await this.pendingWrite;

    return this.logs.read<MemoryCall>(CALLS);
  }

  private async compact(): Promise<number> {
    const lines = await this.logs.read<MemoryCall>(CALLS);
    if (lines.length <= KEEP_CALLS * 2) return lines.length;
    const kept = lines.slice(-KEEP_CALLS);
    await this.logs.replace(CALLS, kept);

    return kept.length;
  }
}
