import type {
  FlowAttempt,
  FlowDecision,
  FlowItem,
} from '@n8n-werk/protocol/host-api/flows';

import type {EntryLog} from '../data/storage';
import type {FlowChange} from './engine';

const FLOW_LOGS = 'flows/';

/**
 * One saved change. Everything a command did is in one entry, so a crash keeps all of it or none: there's never a
 * decision without the action it calls for, or a card that moved with no record of who moved it.
 */
interface Entry {
  v: 1;
  item: FlowItem;
  ended?: FlowAttempt;
  decision?: FlowDecision;
}

/** An item with everything that happened to it. */
export interface FlowRecord {
  item: FlowItem;
  /** Attempts that are over, oldest first. */
  attempts: FlowAttempt[];
  decisions: FlowDecision[];
}

function fold(record: FlowRecord | undefined, entry: Entry): FlowRecord {
  const {ended} = entry;
  const attempts = record?.attempts ?? [];

  return {
    item: entry.item,
    attempts: !ended
      ? attempts
      : attempts.some(a => a.id === ended.id)
        ? attempts.map(a => (a.id === ended.id ? ended : a))
        : [...attempts, ended],
    decisions: entry.decision
      ? [...(record?.decisions ?? []), entry.decision]
      : (record?.decisions ?? []),
  };
}

/** The work items of every project, each kept as a log of its changes. */
export class FlowStore {
  private readonly records = new Map<string, FlowRecord>();
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Logs this process has written whole, so adding to them is safe. */
  private readonly clean = new Set<string>();

  constructor(private readonly logs: EntryLog) {}

  async open(): Promise<void> {
    for (const stream of await this.logs.streams(FLOW_LOGS)) {
      let record: FlowRecord | undefined;

      for (const entry of await this.logs.read<Entry>(stream))
        record = fold(record, entry);

      if (record) this.records.set(record.item.id, record);
    }
  }

  get(itemId: string): FlowRecord | undefined {
    return this.records.get(itemId);
  }

  all(): FlowRecord[] {
    return [...this.records.values()];
  }

  /** Runs one change of an item at a time, so two answers to the same question can't both win. */
  exclusive<T>(itemId: string, run: () => Promise<T>): Promise<T> {
    const before = this.locks.get(itemId) ?? Promise.resolve();
    const result = before.then(run, run);
    const settled = result.then(
      () => {},
      () => {},
    );

    this.locks.set(itemId, settled);
    void settled.then(() => {
      if (this.locks.get(itemId) === settled) this.locks.delete(itemId);
    });

    return result;
  }

  /** Saves a change. It's on disk before this resolves, and nothing changed when it throws. */
  async commit(change: FlowChange): Promise<FlowRecord> {
    const {id} = change.item;
    const stream = `${FLOW_LOGS}${id}.jsonl`;
    const entry: Entry = {v: 1, ...change};

    if (this.clean.delete(id) || !this.records.has(id)) {
      await this.logs.append(stream, [entry]);
    } else {
      // A crash or a failed write can leave the last line cut short, and a line added after it would be lost with it.
      // The first change after either writes the log anew, from the entries that could be read.
      const kept = await this.logs.read<Entry>(stream);
      await this.logs.replace(stream, [...kept, entry]);
    }

    this.clean.add(id);
    const record = fold(this.records.get(id), entry);
    this.records.set(id, record);

    return record;
  }
}
