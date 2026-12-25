import {readFileSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {dirname, join} from 'node:path';

/** One entry in an attempt's feed. An entry is sent again, whole, whenever it changes. */
export interface FeedItem {
  id: string;
  kind: 'message' | 'tool' | 'end';
  /** What it says: the message itself, or what a tool call is for. */
  text: string;
  tool?: string;
  state?: 'running' | 'ok' | 'failed';
  /** When it began, ms since the epoch. */
  at?: number;
  ms?: number;
  /** What a tool call did: its operations, the files it edited, a subagent's steps. */
  steps?: string[];
  /** The end of a tool call's output. */
  output?: string;
}

interface Event {
  type?: string;
  callId?: string;
  toolCallId?: string;
  tool?: string;
  at?: number;
  ok?: boolean;
  text?: string;
  chunk?: string;
  summary?: string;
  output?: string;
  status?: string;
  error?: string;
  durationMs?: number;
  description?: string;
  input?: Record<string, unknown> | null;
  scriptSteps?: {tool?: string; subject?: string; status?: string}[];
  fileEdits?: {path?: string}[];
}

const CHUNK = 1 << 20;
const OUTPUT_TAIL = 6_000;
const MESSAGE_MAX = 20_000;
const MAX_STEPS = 60;

const tail = (s: string, max: number) =>
  s.length > max ? '…' + s.slice(-max) : s;

/** Turns the agent's events into feed entries. */
class Feed {
  readonly items = new Map<string, FeedItem>();
  private readonly changed = new Set<string>();
  private message: FeedItem | undefined;
  private count = 0;

  /** The entries that changed since the last call, in feed order. */
  takeChanged(): FeedItem[] {
    const out = [...this.items.values()].filter(i => this.changed.has(i.id));
    this.changed.clear();

    return out;
  }

  add(e: Event, now?: number): void {
    switch (e.type) {
      case 'assistant.delta':
        if (!this.message) {
          this.message = {id: 'm' + this.count++, kind: 'message', text: ''};
          if (now) this.message.at = now;
        }

        this.message.text = (this.message.text + (e.text ?? '')).slice(
          0,
          MESSAGE_MAX,
        );

        this.put(this.message);

        return;
      case 'context.updated':
        this.message = undefined;

        return;

      case 'tool.started': {
        this.message = undefined;
        if (!e.callId) return;
        // Sent twice: once as the model begins to write the call, then with its input as it runs.
        const item = this.tool(e.callId, e);
        const {title, description, command, name} = e.input ?? {};
        const what = title ?? description ?? command ?? name;
        if (typeof what === 'string') item.text = what;
        if (e.at) item.at = e.at;
        this.put(item);

        return;
      }

      case 'tool.output': {
        const item = e.callId && this.items.get(e.callId);
        if (!item) return;
        item.output = tail((item.output ?? '') + (e.chunk ?? ''), OUTPUT_TAIL);
        this.put(item);

        return;
      }

      case 'tool.finished': {
        if (!e.callId) return;
        const item = this.tool(e.callId, e);
        item.state = e.ok === false ? 'failed' : 'ok';
        if (now && item.at) item.ms = Math.max(0, now - item.at);
        if (e.output) item.output = tail(e.output, OUTPUT_TAIL);
        if (!item.text && e.summary) item.text = e.summary;

        for (const s of e.scriptSteps ?? [])
          this.step(
            item,
            [s.tool, s.subject].filter(Boolean).join(' ') +
              (s.status && s.status !== 'ok' ? ' (' + s.status + ')' : ''),
          );

        for (const f of e.fileEdits ?? [])
          if (f.path) this.step(item, 'edited ' + f.path);
        this.put(item);

        return;
      }

      // A subagent's tool calls belong to the call that started it.
      case 'agent.tool': {
        const item = e.callId && this.items.get(e.callId);
        if (!item || e.status === 'running') return;
        this.step(
          item,
          (e.summary ?? e.tool ?? 'tool') +
            (e.status && e.status !== 'ok' ? ' (' + e.status + ')' : ''),
        );

        this.put(item);

        return;
      }

      case 'turn.finished': {
        this.message = undefined;
        const ok = e.status === 'completed';
        this.put({
          id: 'e' + this.count++,
          kind: 'end',
          state: ok ? 'ok' : 'failed',
          text: ok
            ? 'Agent finished'
            : 'Agent stopped: ' + (e.error ?? e.status ?? 'unknown reason'),
          ...(e.durationMs !== undefined && {ms: e.durationMs}),
        });

        return;
      }

      default:
    }
  }

  private tool(id: string, e: Event): FeedItem {
    return (
      this.items.get(id) ?? {
        id,
        kind: 'tool',
        text: '',
        tool: e.tool ?? 'tool',
        state: 'running',
      }
    );
  }

  private step(item: FeedItem, text: string): void {
    item.steps ??= [];
    if (item.steps.length < MAX_STEPS) item.steps.push(tail(text, 300));
  }

  private put(item: FeedItem): void {
    this.items.set(item.id, item);
    this.changed.add(item.id);
  }
}

/** Follows one attempt's stream.jsonl, reading only what was added since the last look. */
export class FeedReader {
  feed = new Feed();
  private offset = 0;
  private rest = Buffer.alloc(0);
  private caughtUp = false;
  private busy: Promise<{reset: boolean; items: FeedItem[]}> | undefined;

  constructor(private readonly file: string) {}

  /** What changed. With reset, the file was started over by a run reusing the label, and items is everything. */
  read(): Promise<{reset: boolean; items: FeedItem[]}> {
    this.busy ??= this.readNew().finally(() => (this.busy = undefined));

    return this.busy;
  }

  private async readNew(): Promise<{reset: boolean; items: FeedItem[]}> {
    let reset = false;
    const fd = await open(this.file, 'r').catch(() => undefined);
    if (!fd) return {reset, items: []};

    try {
      const {size} = await fd.stat();

      if (size < this.offset) {
        reset = true;
        this.feed = new Feed();
        this.offset = 0;
        this.rest = Buffer.alloc(0);
        this.caughtUp = false;
      }

      while (this.offset < size) {
        const chunk = Buffer.alloc(Math.min(CHUNK, size - this.offset));
        const {bytesRead} = await fd.read(chunk, 0, chunk.length, this.offset);
        if (bytesRead === 0) break;
        this.offset += bytesRead;
        const data = Buffer.concat([this.rest, chunk.subarray(0, bytesRead)]);
        const end = data.lastIndexOf(10) + 1;
        this.rest = data.subarray(end);
        // Events that were there before we looked have no arrival time of their own.
        const now = this.caughtUp ? Date.now() : undefined;

        for (const line of data.subarray(0, end).toString('utf8').split('\n')) {
          if (!line) continue;

          try {
            this.feed.add(JSON.parse(line) as Event, now);
          } catch {
            // Not an event line.
          }
        }
      }

      if (!this.caughtUp) this.addTimes();
      this.caughtUp = true;

      return {reset, items: this.feed.takeChanged()};
    } finally {
      await fd.close();
    }
  }

  /** Once the agent has ended, timeline.jsonl says when each event arrived. */
  private addTimes(): void {
    try {
      const timeline = readFileSync(
        join(dirname(this.file), 'timeline.jsonl'),
        'utf8',
      );

      const started = new Map<string, number>();

      for (const line of timeline.split('\n')) {
        if (!line) continue;
        const {at, type, callId} = JSON.parse(line) as Event;
        if (!at || !callId) continue;
        if (type === 'tool.started') started.set(callId, at);
        const from = started.get(callId);
        const item = this.feed.items.get(callId);
        if (type === 'tool.finished' && from && item) item.ms = at - from;
      }
    } catch {
      // Still running, or from before it was kept.
    }
  }
}
