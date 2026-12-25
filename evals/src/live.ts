import {type FSWatcher, watch as watchFiles} from 'node:fs';
import type {IncomingMessage, ServerResponse} from 'node:http';
import {join} from 'node:path';

import {FeedReader} from './feed.ts';

/** File changes come in bursts while agents work, so they're gathered for this long. */
const GATHER_MS = 100;
/** Catches what a file change can't show, such as a run's process dying, and any change the watcher missed. */
const SWEEP_MS = 3_000;

interface Labelled {
  label: string;
}

interface Client {
  res: ServerResponse;
  /** Run and attempt name of the feed it's showing. */
  watching: string | undefined;
  /** Whether it has the feed so far, which single entries then add to. */
  hasFeed: boolean;
  /** Waiting to be sent, newest version only, so a slow page skips states rather than falling behind. */
  queue: Map<string, string>;
}

const message = (event: string, data: unknown) =>
  'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n';

/**
 * Pushes changes under root to open pages as server-sent events: runs, all of them, on connecting and when one comes
 * or goes; run, one that changed; feed, an attempt's whole feed; item, one entry of it that's new or changed.
 * Reads nothing while no page is open.
 */
export class Live<Run extends Labelled> {
  private readonly clients = new Set<Client>();
  private readonly readers = new Map<string, FeedReader>();
  private runs = new Map<string, string>();
  private watcher: FSWatcher | undefined;
  private sweep: NodeJS.Timeout | undefined;
  private gather: NodeJS.Timeout | undefined;

  constructor(
    private readonly root: string,
    private readonly readRuns: () => Run[],
  ) {}

  connect(
    req: IncomingMessage,
    res: ServerResponse,
    attempt: {run: string; name: string} | undefined,
  ): void {
    res.writeHead(200, {
      'content-type': 'text/event-stream',
      'cache-control': 'no-store',
    });

    res.write('retry: 1000\n\n');
    const c: Client = {
      res,
      watching: attempt && join(attempt.run, 'attempts', attempt.name),
      hasFeed: false,
      queue: new Map(),
    };

    this.clients.add(c);
    res.on('drain', () => this.flush(c));
    req.on('close', () => this.disconnect(c));
    this.start();
    const runs = this.readRuns();
    this.runs = new Map(runs.map(r => [r.label, JSON.stringify(r)]));
    // Others may not have what this read found.
    for (const each of this.clients) this.send(each, 'runs', 'runs', runs);
    if (c.watching) void this.openFeed(c, c.watching);
  }

  close(): void {
    for (const c of this.clients) c.res.end();
    this.clients.clear();
    this.stop();
  }

  private disconnect(c: Client): void {
    this.clients.delete(c);
    if (![...this.clients].some(o => o.watching === c.watching))
      this.readers.delete(c.watching ?? '');
    if (this.clients.size === 0) this.stop();
  }

  private start(): void {
    this.watchRoot();
    this.sweep ??= setInterval(() => {
      this.watchRoot();
      this.update();
      for (const c of this.clients)
        if (!c.res.writableNeedDrain) c.res.write(':\n\n');
    }, SWEEP_MS);
  }

  private stop(): void {
    this.watcher?.close();
    this.watcher = undefined;
    clearInterval(this.sweep);
    this.sweep = undefined;
    clearTimeout(this.gather);
    this.gather = undefined;
  }

  /** Does nothing until the folder exists; the sweep tries again. */
  private watchRoot(): void {
    if (this.watcher) return;

    try {
      this.watcher = watchFiles(this.root, {recursive: true}, () => {
        this.gather ??= setTimeout(() => {
          this.gather = undefined;
          this.update();
        }, GATHER_MS);
      });

      this.watcher.on('error', () => {
        this.watcher?.close();
        this.watcher = undefined;
      });
    } catch {
      this.watcher = undefined;
    }
  }

  private update(): void {
    const runs = this.readRuns();
    const next = new Map(runs.map(r => [r.label, JSON.stringify(r)]));
    const same =
      next.size === this.runs.size &&
      [...next.keys()].every(l => this.runs.has(l));

    if (!same) for (const c of this.clients) this.send(c, 'runs', 'runs', runs);
    else
      for (const r of runs)
        if (next.get(r.label) !== this.runs.get(r.label))
          for (const c of this.clients)
            this.send(c, 'run:' + r.label, 'run', r);
    this.runs = next;
    for (const key of this.readers.keys()) void this.updateFeed(key);
  }

  private async openFeed(c: Client, key: string): Promise<void> {
    if (!this.readers.has(key))
      this.readers.set(
        key,
        new FeedReader(join(this.root, key, 'stream.jsonl')),
      );
    await this.updateFeed(key);
    c.hasFeed = true;
    this.send(c, 'feed', 'feed', [
      ...(this.readers.get(key)?.feed.items.values() ?? []),
    ]);
  }

  private async updateFeed(key: string): Promise<void> {
    const {reset, items} = await this.readers.get(key)!.read();

    for (const c of this.clients) {
      if (c.watching !== key || !c.hasFeed) continue;
      if (reset) this.send(c, 'feed', 'feed', items);
      else for (const i of items) this.send(c, 'item:' + i.id, 'item', i);
    }
  }

  private send(c: Client, key: string, event: string, data: unknown): void {
    // A whole list replaces the single updates waiting behind it.
    const single = {runs: 'run:', feed: 'item:'}[event];
    if (single)
      for (const k of c.queue.keys())
        if (k.startsWith(single)) c.queue.delete(k);
    c.queue.delete(key);
    c.queue.set(key, message(event, data));
    this.flush(c);
  }

  private flush(c: Client): void {
    for (const [key, text] of c.queue) {
      if (c.res.writableNeedDrain) return;
      c.queue.delete(key);
      c.res.write(text);
    }
  }
}
