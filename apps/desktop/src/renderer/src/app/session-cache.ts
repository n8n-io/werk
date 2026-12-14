import type {CoreEvent} from '@n8n-loop/protocol';
import type {SessionInfo} from '@n8n-loop/protocol/host-api/types';

import type {
  Action,
  Transcript,
} from '../features/transcript/transcript-reducer';

const MAX_CACHED_SESSIONS = 6;
const MAX_CACHED_EVENTS = 12_000;

class CachedSession {
  readonly events: CoreEvent[];
  turns = 0;
  private snapshot?: Transcript;
  private snapshotLength: number;

  constructor(
    public info: SessionInfo,
    transcript: Transcript,
  ) {
    this.events = info.events.slice();

    for (const event of this.events) {
      if (event.type === 'turn.started') this.turns++;
    }

    this.snapshot = transcript;
    this.snapshotLength = this.events.length;
  }

  append(event: CoreEvent): void {
    this.events.push(event);
    if (event.type === 'turn.started') this.turns++;
  }

  applied(previous: Transcript, next: Transcript): void {
    this.snapshot = this.snapshot === previous ? next : undefined;
    this.snapshotLength = this.events.length;
  }

  restore(): Action {
    return this.snapshot && this.snapshotLength === this.events.length
      ? {type: 'restore', transcript: this.snapshot}
      : {type: 'load', events: this.events};
  }
}

export class SessionCache {
  private eventCount = 0;
  private readonly sessions = new Map<string, CachedSession>();

  get(id: string): CachedSession | undefined {
    return this.sessions.get(id);
  }

  save(info: SessionInfo, transcript: Transcript): number {
    const id = info.threadId;
    if (!id) return 0;
    const current = new CachedSession(info, transcript);
    this.remove(id);
    this.sessions.set(id, current);
    this.eventCount += current.events.length;
    this.trim(id);

    return current.turns;
  }

  append(id: string, event: CoreEvent): void {
    const entry = this.sessions.get(id);
    if (!entry) return;
    entry.append(event);
    this.eventCount++;
    this.trim(id);
  }

  private remove(id: string): void {
    const entry = this.sessions.get(id);
    if (!entry) return;
    this.eventCount -= entry.events.length;
    this.sessions.delete(id);
  }

  private trim(keepId?: string): void {
    for (const id of this.sessions.keys()) {
      if (
        this.sessions.size <= 1 ||
        (this.sessions.size <= MAX_CACHED_SESSIONS &&
          this.eventCount <= MAX_CACHED_EVENTS)
      )
        return;
      if (id === keepId) continue;
      this.remove(id);
    }
  }
}
