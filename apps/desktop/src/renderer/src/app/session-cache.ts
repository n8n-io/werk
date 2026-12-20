import type {CoreEvent} from '@n8n-loop/protocol';
import type {SessionInfo} from '@n8n-loop/protocol/host-api/types';

import {
  reduce,
  type Transcript,
} from '../features/transcript/transcript-reducer';

const MAX_CACHED_SESSIONS = 24;
const MAX_CACHED_ITEMS = 36_000;

class CachedSession {
  info: SessionInfo;
  eventCount = 0;
  lastSeq = -1;
  turns = 0;

  constructor(
    info: SessionInfo,
    public transcript: Transcript,
  ) {
    // Keep the rendered transcript, not the thousands of deltas that built it.
    this.info = {...info, events: [], eventsOmitted: true};
    this.record(info.events);
  }

  record(events: CoreEvent[]): void {
    this.eventCount += events.length;
    this.lastSeq = events.at(-1)?.seq ?? this.lastSeq;

    for (const event of events) {
      if (event.type === 'turn.started') this.turns++;
    }
  }

  get size(): number {
    return this.transcript.items.length + this.transcript.steps.length;
  }
}

export class SessionCache {
  private readonly sessions = new Map<string, CachedSession>();

  get(id: string): CachedSession | undefined {
    return this.sessions.get(id);
  }

  save(info: SessionInfo, transcript: Transcript): number {
    const id = info.threadId;
    if (!id) return 0;
    const current = new CachedSession(info, transcript);
    this.sessions.delete(id);
    this.sessions.set(id, current);
    this.trim(id);

    return current.turns;
  }

  apply(events: CoreEvent[], previous?: Transcript, next?: Transcript): void {
    const first = events[0];
    if (!first) return;
    const entry = this.sessions.get(first.sessionId);
    if (!entry) return;
    // Reuse the frame unless a switch cancelled it or the screen includes a local-only error.
    entry.transcript =
      next && entry.transcript === previous
        ? next
        : reduce(entry.transcript, {type: 'events', events});

    entry.record(events);
    this.trim(first.sessionId);
  }

  private trim(keepId: string): void {
    let size = 0;
    for (const entry of this.sessions.values()) size += entry.size;

    for (const [id, entry] of this.sessions) {
      if (this.sessions.size <= MAX_CACHED_SESSIONS && size <= MAX_CACHED_ITEMS)
        return;
      if (id === keepId) continue;
      size -= entry.size;
      this.sessions.delete(id);
    }
  }
}
