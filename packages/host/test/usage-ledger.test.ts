import assert from 'node:assert/strict';
import {mkdtempSync, readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {priceCall} from '@n8n-werk/core';
import type {UsageRecord} from '@n8n-werk/protocol';

import {botOwner} from '../src/composition/usage.ts';
import {
  HOURLY_RETENTION_HOURS,
  importedRecord,
  UsageLedger,
} from '../src/usage-ledger.ts';

const dataDir = () => mkdtempSync(path.join(tmpdir(), 'loop-ledger-'));
const at = new Date(2026, 10, 21, 10).getTime();

const call = (more: Partial<UsageRecord> = {}): UsageRecord => {
  const usage = {
    input: 1_000_000,
    noCache: 1_000_000,
    cacheRead: 0,
    cacheWrite: 0,
    output: 100_000,
  };

  const price = {input: 3, output: 15};

  return {
    v: 1,
    at,
    feature: 'agent',
    threadId: 't1',
    projectId: 'p1',
    modelId: 'anthropic/sonnet',
    modelName: 'Sonnet',
    providerId: 'anthropic',
    apiModel: 'claude-sonnet',
    status: 'ok',
    usage,
    price,
    cost: priceCall(usage, price),
    ...more,
  };
};

test('a thread keeps what each call cost when it ran, whatever its model is now', async () => {
  const ledger = new UsageLedger(dataDir());
  await ledger.record(call());
  // Switched to a pricier model: only calls from then on are priced at its rates.
  await ledger.record(
    call({
      modelId: 'anthropic/opus',
      modelName: 'Opus',
      price: {input: 15, output: 75},
      cost: priceCall(
        {
          input: 1_000_000,
          noCache: 1_000_000,
          cacheRead: 0,
          cacheWrite: 0,
          output: 0,
        },
        {input: 15, output: 75},
      ),
    }),
  );

  const spend = (await ledger.spend('t1'))!;
  assert.equal(spend.calls, 2);
  assert.equal(spend.cost, 3 + 1.5 + 15);
  assert.deepEqual(
    (await ledger.report())
      .map(e => [e.modelId, e.calls, e.cost?.total])
      .sort(),
    [
      ['anthropic/opus', 1, 15],
      ['anthropic/sonnet', 1, 4.5],
    ],
  );
});

test("the ledger survives a relaunch, and a deleted thread's spend stays in it", async () => {
  const dir = dataDir();
  const first = new UsageLedger(dir);
  first.record(call());
  first.record(call({feature: 'memory.observer'}));
  first.record(call({threadId: 't2'}));
  await first.flush();

  const relaunched = new UsageLedger(dir);
  assert.equal((await relaunched.spend('t1'))!.calls, 2);
  assert.equal((await relaunched.spend('t2'))!.calls, 1);
  assert.equal(
    (await relaunched.report()).reduce((s, e) => s + e.calls, 0),
    3,
  );

  assert.deepEqual(readdirSync(path.join(dir, 'usage')).sort(), [
    '2026-11.jsonl',
    'imported.json',
  ]);
});

test('stopped calls and models without prices are counted apart, not as free', async () => {
  const ledger = new UsageLedger(dataDir());
  await ledger.record(call({status: 'aborted', usage: null, cost: null}));
  await ledger.record(call({price: null, cost: null}));

  const spend = (await ledger.spend('t1'))!;
  assert.equal(spend.calls, 2);
  assert.equal(spend.unpriced, 1);
  assert.equal(spend.cost, 0);

  const entries = await ledger.report();
  assert.equal(
    entries.reduce((s, e) => s + e.unreported, 0),
    1,
  );

  assert.ok(entries.every(e => e.cost === null));
});

test('plan calls are kept apart from API calls, and survive a relaunch', async () => {
  const dir = dataDir();
  const ledger = new UsageLedger(dir);
  ledger.record(call());
  ledger.record(
    call({
      modelId: 'claude-subscription/sonnet',
      subscription: true,
    }),
  );

  await ledger.flush();

  const spend = (await ledger.spend('t1'))!;
  assert.equal(spend.cost, 9);
  assert.equal(spend.planCost, 4.5);

  const relaunched = new UsageLedger(dir);
  const entries = await relaunched.report();
  assert.deepEqual(
    entries.map(e => [e.modelId, e.subscription ?? false]).sort(),
    [
      ['anthropic/sonnet', false],
      ['claude-subscription/sonnet', true],
    ],
  );

  assert.equal((await relaunched.spend('t1'))!.planCost, 4.5);
});

test("work no thread owns is no project's either", async () => {
  const ledger = new UsageLedger(dataDir());
  await ledger.record(call({feature: 'memory.dream', threadId: undefined}));

  const [e] = await ledger.report();
  assert.equal(e!.feature, 'memory.dream');
  assert.equal(e!.workspaceId, undefined);
});

test('thread spend includes memory tokens and preserves known cost when another call is unpriced', async () => {
  const ledger = new UsageLedger(dataDir());
  await ledger.record(call());
  await ledger.record(call({feature: 'memory.observer'}));

  const total = (await ledger.spend('t1'))!;
  assert.equal(total.usage.inputTokens, 2_000_000);
  assert.equal(total.cost, 9);
  assert.equal(total.unpriced, 0);
  assert.equal(total.unreported, 0);

  await ledger.record(call({feature: 'subagent', price: null, cost: null}));
  const partial = (await ledger.spend('t1'))!;
  assert.equal(partial.cost, 9);
  assert.equal(partial.unpriced, 1);
});

test("spend is pushed when a thread's call is recorded", async () => {
  const ledger = new UsageLedger(dataDir());
  const pushed: number[] = [];
  ledger.onSpend(s => pushed.push(s.calls));
  await ledger.record(call());
  await ledger.record(call());

  assert.deepEqual(pushed, [1, 2]);
});

test("calls from before the ledger are imported once, priced at their thread's model now and marked approximate", async () => {
  const dir = dataDir();
  let imports = 0;

  const legacy = () => {
    imports++;

    return [
      importedRecord(
        {at, feature: 'agent', threadId: 'old', projectId: 'p1'},
        {
          modelId: 'anthropic/sonnet',
          modelName: 'Sonnet',
          providerId: 'anthropic',
          apiModel: 'claude-sonnet',
          price: {
            input: 3,
            output: 15,
            tiers: [{above: 200_000, input: 6, output: 22.5}],
          },
        },
        {
          inputTokens: 2_000_000,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        },
        4,
        priceCall,
      ),
    ];
  };

  const ledger = new UsageLedger(dir, legacy);
  // A call recorded first can't be counted twice by the import.
  await ledger.record(call({threadId: 'new'}));

  const spend = (await ledger.spend('old'))!;
  assert.equal(spend.calls, 4);
  // Summed calls are priced at base rates, not as one call over the long-context threshold.
  assert.equal(spend.cost, 6);
  assert.equal(spend.approximate, true);
  assert.equal((await ledger.spend('new'))!.approximate, false);

  await new UsageLedger(dir, legacy).report();
  assert.equal(imports, 1);
});

test("a bot's calls are stamped with it when they're recorded, and keep it after the bot is gone", async () => {
  const dir = dataDir();
  let bots = [{id: 'b1', workspaceId: 'bp', threadId: 'bt'}];
  const privateTo: Record<string, string | undefined> = {own: 'b1'};
  const owner = () => botOwner(bots, id => ({privateTo: privateTo[id]}));

  const ledger = new UsageLedger(dir, undefined, owner);
  ledger.record(call({threadId: 'bt', projectId: 'bp'}));
  // A thread it started for itself, in one of the user's projects.
  ledger.record(call({threadId: 'own', projectId: 'p1'}));
  // Its upkeep, tagged with it by the caller.
  ledger.record(call({feature: 'bot-status', botId: 'b1', threadId: 'bt'}));
  ledger.record(call());
  await ledger.flush();

  const botOf = async (e: {threadId?: string; feature: string}) =>
    (await ledger.report()).find(
      x => x.threadId === e.threadId && x.feature === e.feature,
    )?.botId;

  assert.equal(await botOf({threadId: 'bt', feature: 'agent'}), 'b1');
  assert.equal(await botOf({threadId: 'own', feature: 'agent'}), 'b1');
  assert.equal(await botOf({threadId: 'bt', feature: 'bot-status'}), 'b1');
  assert.equal(await botOf({threadId: 't1', feature: 'agent'}), undefined);

  // Deleted, and its thread taken over by the user: what it spent is still its own.
  bots = [];
  privateTo.own = undefined;
  const relaunched = new UsageLedger(dir, undefined, owner);
  assert.equal(
    (await relaunched.report())
      .filter(e => e.botId === 'b1')
      .reduce((n, e) => n + e.calls, 0),
    3,
  );
});

test("calls written before bots were stamped are matched to a bot by its place when they're read", async () => {
  const dir = dataDir();
  const initial = new UsageLedger(dir);
  initial.record(call({threadId: 'bt', projectId: 'bp'}));
  await initial.flush();

  const ledger = new UsageLedger(dir, undefined, () =>
    botOwner([{id: 'b1', workspaceId: 'bp', threadId: 'bt'}], () => undefined),
  );

  assert.equal((await ledger.report())[0]!.botId, 'b1');
});

test('an import over several months keeps every call, each in its own month', async () => {
  const dir = dataDir();
  const october = new Date(2026, 9, 3, 10).getTime();
  const records = Array.from({length: 500}, (_, i) =>
    call({at: i % 2 ? at : october, threadId: `t${i}`}),
  );

  const ledger = new UsageLedger(dir, () => records);
  const entries = await ledger.report();

  assert.deepEqual(
    readdirSync(path.join(dir, 'usage'))
      .filter(f => f.endsWith('.jsonl'))
      .sort(),
    ['2026-10.jsonl', '2026-11.jsonl'],
  );

  assert.equal(
    entries.reduce((n, e) => n + e.calls, 0),
    500,
  );

  assert.equal((await ledger.spend('t1'))!.approximate, true);
  // Read back from disk, the same calls are there.
  assert.equal(
    (await new UsageLedger(dir).report()).reduce((n, e) => n + e.calls, 0),
    500,
  );
});

test('monthly aggregate cache avoids re-reading unchanged JSONL streams and preserves hourly buckets across cold restarts', async () => {
  const docs = new Map<string, string>();
  const streams = new Map<string, unknown[]>();
  let streamVersion = 1000;
  let logReads = 0;
  const hourMs = 3_600_000;
  let clock = new Date(2026, 10, 29, 14, 25).getTime();
  const currentHour = Math.floor(clock / hourMs) * hourMs;

  const storage = {
    documents: {
      read: async (name: string) => docs.get(name),
      write: async (name: string, text: string) => {
        docs.set(name, text);
      },
      version: async (name: string) => (streams.has(name) ? streamVersion : 0),
      setAside: async () => {},
    },
    logs: {
      append: async (stream: string, entries: readonly unknown[]) => {
        const list = streams.get(stream) ?? [];
        list.push(...entries);
        streams.set(stream, list);
        streamVersion += 1;
      },
      replace: async (stream: string, entries: readonly unknown[]) => {
        streams.set(stream, [...entries]);
        streamVersion += 1;
      },
      read: async <T>(stream: string): Promise<T[]> => {
        logReads += 1;

        return (streams.get(stream) ?? []) as T[];
      },
      streams: async (prefix: string) =>
        [...streams.keys()].filter(k => k.startsWith(prefix)).sort(),
    },
  };

  // Seed recent records (plus one right on the 72h boundary) before first load.
  await storage.logs.append('usage/2026-11.jsonl', [
    call({
      at: currentHour - HOURLY_RETENTION_HOURS * hourMs + 5 * 60_000,
      threadId: 'boundary',
    }),
    call({at: currentHour - 2 * hourMs + 10_000, threadId: 't1'}),
    call({at: currentHour + 5_000, threadId: 't1'}),
  ]);

  const first = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => clock,
  );

  assert.equal(
    (await first.report()).reduce((n, e) => n + e.calls, 0),
    3,
  );

  assert.equal((await first.spend('t1'))!.calls, 2);
  assert.equal((await first.reportHourly()).length, 3);
  assert.equal(logReads, 1);
  assert.equal(docs.has('usage-cache/2026-11.json'), true);

  // Cold restart with unchanged streamVersion hits usage-cache with 0 log reads and preserves reportHourly().
  logReads = 0;
  const second = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => clock,
  );

  assert.equal((await second.spend('t1'))!.calls, 2);
  assert.deepEqual(
    (await second.reportHourly())
      .filter(e => e.threadId === 't1')
      .map(e => [e.hourStartMs, e.calls, e.cost?.total])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [currentHour - 2 * hourMs, 1, 4.5],
      [currentHour, 1, 4.5],
    ],
  );

  assert.equal(
    (await second.reportHourly()).some(e => e.threadId === 'boundary'),
    true,
  );

  assert.equal(logReads, 0);

  // Advancing the clock past 72h on another cold restart still hits the cache and prunes stale hourly buckets.
  clock += hourMs;
  const afterExpiry = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => clock,
  );

  assert.equal(
    (await afterExpiry.reportHourly()).some(e => e.threadId === 'boundary'),
    false,
  );

  assert.equal(
    (await afterExpiry.reportHourly())
      .filter(e => e.threadId === 't1')
      .reduce((n, e) => n + e.calls, 0),
    2,
  );

  assert.equal(logReads, 0);

  // An older v1 cache lacking hourlyEntries falls back to re-reading the JSONL stream so hourly charts aren't blank.
  docs.set(
    'usage-cache/2026-11.json',
    JSON.stringify({
      v: 1,
      streamVersion,
      entries: await second.report(),
      spends: [await second.spend('t1')],
    }),
  );

  const upgraded = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => clock,
  );

  assert.equal(
    (await upgraded.reportHourly())
      .filter(e => e.threadId === 't1')
      .reduce((n, e) => n + e.calls, 0),
    2,
  );

  assert.equal(logReads, 1);

  // Appending to the stream bumps its version, invalidating the cache.
  logReads = 0;
  await storage.logs.append('usage/2026-11.jsonl', [
    call({at: currentHour + hourMs + 1_000, threadId: 't1'}),
  ]);

  const third = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => clock,
  );

  assert.equal((await third.spend('t1'))!.calls, 3);
  assert.equal(
    (await third.reportHourly())
      .filter(e => e.threadId === 't1')
      .reduce((n, e) => n + e.calls, 0),
    3,
  );

  assert.equal(logReads, 1);
});

test('hourly report buckets recent calls by hour without bloating daily entries and prunes past 72h', async () => {
  const dir = dataDir();
  const hourMs = 3_600_000;
  let clock = new Date(2026, 10, 29, 14, 25).getTime();
  const currentHour = Math.floor(clock / hourMs) * hourMs;

  const ledger = new UsageLedger(
    dir,
    undefined,
    undefined,
    undefined,
    () => clock,
  );

  // Historical call 10 days ago: counted in daily report(), excluded from reportHourly().
  ledger.record(
    call({
      at: currentHour - 10 * 24 * hourMs,
      threadId: 'old-thread',
    }),
  );

  // Call right at the 72h retention boundary: kept initially, then pruned once the clock advances an hour.
  ledger.record(
    call({
      at: currentHour - HOURLY_RETENTION_HOURS * hourMs + 5 * 60_000,
      threadId: 'boundary',
    }),
  );

  // Two calls in the same hour for t1 sum into one hourly bucket; another hour stays separate.
  ledger.record(call({at: currentHour - 2 * hourMs + 10_000, threadId: 't1'}));
  ledger.record(call({at: currentHour - 2 * hourMs + 50_000, threadId: 't1'}));
  ledger.record(call({at: currentHour + 5_000, threadId: 't1'}));
  await ledger.flush();

  // Daily report merges same-day calls across hours into a single daily entry per thread.
  const dailyT1 = (await ledger.report()).filter(e => e.threadId === 't1');
  assert.equal(dailyT1.length, 1);
  assert.equal(dailyT1[0]!.calls, 3);
  assert.equal(
    (await ledger.report()).some(e => e.threadId === 'old-thread'),
    true,
  );

  // Hourly report keeps only recent buckets and splits t1 across its two hours.
  const hourly = await ledger.reportHourly();
  assert.equal(
    hourly.some(e => e.threadId === 'old-thread'),
    false,
  );

  assert.equal(
    hourly.some(e => e.threadId === 'boundary'),
    true,
  );

  assert.deepEqual(
    hourly
      .filter(e => e.threadId === 't1')
      .map(e => [e.hourStartMs, e.calls, e.cost?.total])
      .sort((a, b) => Number(a[0]) - Number(b[0])),
    [
      [currentHour - 2 * hourMs, 2, 9],
      [currentHour, 1, 4.5],
    ],
  );

  // Advance clock by 1 hour: the 73h-old boundary bucket is pruned on reportHourly() and on fresh load().
  clock += hourMs;
  assert.equal(
    (await ledger.reportHourly()).some(e => e.threadId === 'boundary'),
    false,
  );

  const reloaded = new UsageLedger(
    dir,
    undefined,
    undefined,
    undefined,
    () => clock,
  );

  assert.equal(
    (await reloaded.reportHourly()).some(e => e.threadId === 'boundary'),
    false,
  );

  assert.equal(
    (await reloaded.reportHourly())
      .filter(e => e.threadId === 't1')
      .reduce((n, e) => n + e.calls, 0),
    3,
  );
});

test('month cache is not written after a failed append so phantom calls cannot persist across restarts', async () => {
  const docs = new Map<string, string>();
  const streams = new Map<string, unknown[]>();
  const versions = new Map<string, number>();
  let failNextAppend = true;

  const storage = {
    documents: {
      async read(name: string) {
        return docs.get(name);
      },
      async write(name: string, body: string) {
        docs.set(name, body);
      },
      async remove(name: string) {
        docs.delete(name);
      },
      async setAside() {},
      async list(prefix: string) {
        return [...docs.keys()].filter(k => k.startsWith(prefix));
      },
      async version(name: string) {
        return versions.get(name) ?? 0;
      },
    },
    logs: {
      async append(name: string, entries: readonly unknown[]) {
        if (failNextAppend) {
          failNextAppend = false;
          throw new Error('disk full');
        }

        const list = streams.get(name) ?? [];
        list.push(...entries);
        streams.set(name, list);
        versions.set(name, (versions.get(name) ?? 0) + 1);
      },
      async read<T>(name: string) {
        return (streams.get(name) ?? []) as T[];
      },
      async streams(prefix: string) {
        return [...streams.keys()].filter(k => k.startsWith(prefix));
      },
      async replace(name: string, entries: readonly unknown[]) {
        streams.set(name, [...entries]);
        versions.set(name, (versions.get(name) ?? 0) + 1);
      },
    },
  };

  const at = new Date(2026, 10, 29, 14, 25).getTime();
  const ledger = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => at,
  );

  // First append fails; second succeeds.
  ledger.record(call({at, threadId: 't1'}));
  ledger.record(call({at: at + 1_000, threadId: 't1'}));
  await ledger.flush();

  // Cache must not have been written for the diverged stream.
  assert.equal(docs.has('usage-cache/2026-11.json'), false);

  // Cold restart reads the log directly and sees only the 1 persisted call.
  const restarted = new UsageLedger(
    '/unused',
    undefined,
    undefined,
    storage,
    () => at,
  );

  assert.equal((await restarted.spend('t1'))!.calls, 1);
});

test('populates workspaceId on daily and hourly entries and rebuilds stale v4 cache', async () => {
  const dir = dataDir();
  const {mkdirSync, writeFileSync} = await import('node:fs');
  const now = new Date(2026, 3, 10, 14, 30, 0).getTime();
  const usageDir = path.join(dir, 'usage');
  const cacheDir = path.join(dir, 'usage-cache');
  mkdirSync(usageDir, {recursive: true});
  mkdirSync(cacheDir, {recursive: true});

  const rec = call({at: now - 60_000, threadId: 'th-1', projectId: 'ws-1'});
  const streamFile = path.join(usageDir, '2026-04.jsonl');
  writeFileSync(streamFile, JSON.stringify(rec) + '\n');
  // Write a stale v4 cache with legacy projectId instead of workspaceId
  writeFileSync(
    path.join(cacheDir, '2026-04.json'),
    JSON.stringify({
      v: 4,
      streamVersion: 1,
      entries: [
        {
          day: '2026-04-10',
          threadId: 'th-1',
          projectId: 'ws-1',
          feature: 'agent',
          modelId: rec.modelId,
          modelName: rec.modelName,
          usage: rec.usage,
          cost: null,
          calls: 1,
          unreported: 0,
          approximate: false,
        },
      ],
      hourlyEntries: [],
      spends: [],
    }),
  );

  const ledger = new UsageLedger(
    dir,
    undefined,
    undefined,
    undefined,
    () => now,
  );

  const daily = await ledger.report();
  const hourly = await ledger.reportHourly();

  assert.equal(daily.length, 1);
  assert.equal(daily[0]!.workspaceId, 'ws-1');
  assert.equal('projectId' in daily[0]!, false);
  assert.equal(hourly.length, 1);
  assert.equal(hourly[0]!.workspaceId, 'ws-1');
  assert.equal('projectId' in hourly[0]!, false);
});
