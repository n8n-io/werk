import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {Session} from '@n8n-werk/core';
import {
  DEFAULT_SCRATCHPAD_LIST_KEYS_LIMIT,
  DEFAULT_SCRATCHPAD_READ_LIMIT,
  MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS,
  MAX_SCRATCHPAD_ENTRY_DATA_CHARS,
  MAX_SCRATCHPAD_READ_OUTPUT_CHARS,
  MAX_SCRATCHPAD_TTL_MS,
  type CoreEvent,
} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {MemoryScratchpadStorage} from '../src/data/scratchpad-storage.ts';
import {
  SCRATCHPAD_TOOL,
  scratchpadTools,
} from '../src/scratchpad/scratchpad-tool.ts';
import {ScratchpadStore} from '../src/stores/scratchpad-store.ts';

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

function fakeModel(replies: unknown[][]) {
  let next = 0;

  return {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doGenerate() {
      throw new Error('unused');
    },
    async doStream() {
      const chunks = replies[next++] ?? [];

      return {
        stream: new ReadableStream({
          start(c) {
            for (const chunk of chunks) c.enqueue(chunk);
            c.close();
          },
        }),
      };
    },
  };
}

const call = (toolName: string, input: object, toolCallId: string) => ({
  type: 'tool-call',
  toolCallId,
  toolName,
  input: JSON.stringify(input),
});

const finish = (unified: string) => ({
  type: 'finish',
  usage,
  finishReason: {unified, raw: unified},
});

const text = (id: string, delta: string) => [
  {type: 'text-start', id},
  {type: 'text-delta', id, delta},
  {type: 'text-end', id},
];

test('scratchpad tool supports list_pads, write/upsert, optimistic concurrency, append, read, and delete', async () => {
  const changed: Array<string | undefined> = [];
  const store = new ScratchpadStore(new MemoryScratchpadStorage(), padId =>
    changed.push(padId),
  );

  const provider = scratchpadTools({store, actor: () => 'Chief of Staff'});
  const tool = provider.tools[SCRATCHPAD_TOOL]!;
  const runCtx = {} as never;

  const empty = await tool.run({action: 'list_pads'}, runCtx);
  assert.equal(empty.ok, true);
  assert.match(empty.output, /status-ledger/);
  assert.match(empty.output, /trace-audit/);

  // Write with expectedVersion=0
  const wrote = await tool.run(
    {
      action: 'write',
      pad: 'status-ledger',
      key: '2026-11-28:eng',
      content: 'Shipped shared scratchpad.',
      data: {status: 'green', shipped: ['scratchpad']},
      expectedVersion: 0,
    },
    runCtx,
  );

  assert.equal(wrote.ok, true);
  assert.match(wrote.output, /status-ledger\/2026-11-28:eng \(v1\)/);
  assert.match(wrote.output, /Chief of Staff/);

  // Stale expectedVersion fails with conflict details
  const conflict = await tool.run(
    {
      action: 'upsert',
      pad: 'status-ledger',
      key: '2026-11-28:eng',
      content: 'Conflicting edit',
      expectedVersion: 0,
    },
    runCtx,
  );

  assert.equal(conflict.ok, false);
  assert.match(conflict.output, /Version conflict/);
  assert.match(conflict.output, /actual v1/);

  // Matching expectedVersion succeeds
  const updated = await tool.run(
    {
      action: 'upsert',
      pad: 'status-ledger',
      key: '2026-11-28:eng',
      content: 'Updated status.',
      expectedVersion: 1,
    },
    runCtx,
  );

  assert.equal(updated.ok, true);
  assert.match(updated.output, /\(v2\)/);

  // Append to trace-audit
  const appended = await tool.run(
    {
      action: 'append',
      pad: 'trace-audit',
      keyPrefix: '2026-11-28:audit',
      content: 'All bots healthy.',
      data: {anomalies: 0},
    },
    runCtx,
  );

  assert.equal(appended.ok, true);
  assert.match(appended.output, /Appended trace-audit\/2026-11-28:audit:/);

  // List pads shows both pads
  const listed = await tool.run({action: 'list_pads'}, runCtx);
  assert.equal(listed.ok, true);
  assert.match(listed.output, /status-ledger/);
  assert.match(listed.output, /trace-audit/);

  // Read with search
  const read = await tool.run(
    {action: 'read', pad: 'status-ledger', search: 'Updated'},
    runCtx,
  );

  assert.equal(read.ok, true);
  assert.match(read.output, /Updated status/);
  assert.match(read.output, /v2/);

  // Delete entry
  const deleted = await tool.run(
    {action: 'delete', pad: 'status-ledger', key: '2026-11-28:eng'},
    runCtx,
  );

  assert.equal(deleted.ok, true);
  const afterDelete = await tool.run(
    {action: 'read', pad: 'status-ledger'},
    runCtx,
  );

  assert.match(afterDelete.output, /No entries found/);

  assert.ok(changed.includes('status-ledger'));
  assert.ok(changed.includes('trace-audit'));
});

test('scratchpad tool runs without approval prompts even under read-only policy', async () => {
  const work = mkdtempSync(path.join(tmpdir(), 'loop-scratchpad-ro-'));

  try {
    const store = new ScratchpadStore(new MemoryScratchpadStorage());
    const provider = scratchpadTools({store, actor: () => 'Audit Bot'});
    const model = fakeModel([
      [
        call(
          SCRATCHPAD_TOOL,
          {
            action: 'write',
            pad: 'status-ledger',
            key: '2026-11-28:audit-bot',
            content: 'Read-only bot wrote status cleanly.',
            data: {status: 'green'},
          },
          'c1',
        ),
        finish('tool-calls'),
      ],
      [
        call(
          SCRATCHPAD_TOOL,
          {
            action: 'read',
            pad: 'status-ledger',
            key: '2026-11-28:audit-bot',
          },
          'c2',
        ),
        finish('tool-calls'),
      ],
      [...text('t1', 'Recorded status in scratchpad.'), finish('stop')],
    ]);

    const events: CoreEvent[] = [];
    let askedApproval = false;
    const session = new Session({
      model: model as never,
      sandbox: new LocalSandbox({root: work, isolation: 'none'}),
      policy: 'read-only',
      loadTools: async () => provider,
      onEvent: ev => events.push(ev),
      askApproval: async () => {
        askedApproval = true;

        return {approved: false};
      },
    });

    await session.handle({type: 'session.message', text: 'Log today status'});

    // No approval request was ever triggered
    assert.equal(askedApproval, false);

    // Both scratchpad tool calls succeeded
    const finished = events.filter(ev => ev.type === 'tool.finished');
    assert.equal(finished.length, 2);
    assert.ok(finished.every(ev => ev.ok));

    // Entry persisted in store with actor attribution
    const entries = await store.readEntries({padId: 'status-ledger'});
    assert.equal(entries.length, 1);
    assert.equal(entries[0]?.key, '2026-11-28:audit-bot');
    assert.equal(entries[0]?.updatedBy, 'Audit Bot');
  } finally {
    rmSync(work, {recursive: true, force: true});
  }
});

test('scratchpad tool enforces default read limit, 16KB output cap, and truncation notices', async () => {
  const store = new ScratchpadStore(new MemoryScratchpadStorage());
  const provider = scratchpadTools({store, actor: () => 'Worker'});
  const tool = provider.tools[SCRATCHPAD_TOOL]!;
  const runCtx = {} as never;

  // Populate 25 small entries -> default read limit (20) caps output and appends truncation notice.
  const base = Date.now() - 60_000;

  for (let i = 0; i < 25; i++) {
    await store.upsertEntry(
      {
        padId: 'many-items',
        key: `item-${String(i).padStart(2, '0')}`,
        content: `Short note #${i}`,
        actor: 'Worker',
      },
      base + i * 100,
    );
  }

  const defaultRead = await tool.run(
    {action: 'read', pad: 'many-items'},
    runCtx,
  );

  assert.equal(defaultRead.ok, true);
  assert.match(
    defaultRead.output,
    /Truncated: showing 20 of 25 matching entries \(5 omitted/,
  );

  assert.match(defaultRead.output, /list_keys/);
  assert.ok(defaultRead.output.length <= MAX_SCRATCHPAD_READ_OUTPUT_CHARS);
  assert.equal(DEFAULT_SCRATCHPAD_READ_LIMIT, 20);

  // Reject limit > 100
  const overLimit = await tool.run(
    {action: 'read', pad: 'many-items', limit: 101},
    runCtx,
  );

  assert.equal(overLimit.ok, false);
  assert.match(overLimit.output, /100/);

  // Populate 5 entries of 5,000 chars each -> character budget (16,000) caps output.
  for (let i = 0; i < 5; i++) {
    await store.upsertEntry(
      {
        padId: 'large-items',
        key: `big-${i}`,
        content: `entry-${i}: ` + 'a'.repeat(5_000),
        actor: 'Worker',
      },
      base + i * 100,
    );
  }

  const budgeted = await tool.run(
    {action: 'read', pad: 'large-items', limit: 10},
    runCtx,
  );

  assert.equal(budgeted.ok, true);
  assert.ok(budgeted.output.length <= MAX_SCRATCHPAD_READ_OUTPUT_CHARS);
  assert.match(budgeted.output, /Truncated: showing \d+ of 5 matching entries/);
  assert.match(budgeted.output, /16,000-character output cap/);
  assert.match(budgeted.output, /list_keys/);

  // Single entry near max (16KB content + 4KB data) is also capped <= 16,000 chars.
  await store.upsertEntry(
    {
      padId: 'huge-single',
      key: 'one',
      content: 'b'.repeat(MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS),
      data: {extra: 'c'.repeat(4_000)},
      actor: 'Worker',
    },
    base,
  );

  const singleRead = await tool.run(
    {action: 'read', pad: 'huge-single'},
    runCtx,
  );

  assert.equal(singleRead.ok, true);
  assert.ok(singleRead.output.length <= MAX_SCRATCHPAD_READ_OUTPUT_CHARS);
  assert.match(singleRead.output, /Truncated:/);
});

test('scratchpad tool enforces 16KB per-entry content and data caps with clear errors', async () => {
  const store = new ScratchpadStore(new MemoryScratchpadStorage());
  const provider = scratchpadTools({store, actor: () => 'Worker'});
  const tool = provider.tools[SCRATCHPAD_TOOL]!;
  const runCtx = {} as never;

  const bigContent = await tool.run(
    {
      action: 'write',
      pad: 'notes',
      key: 'k1',
      content: 'x'.repeat(MAX_SCRATCHPAD_ENTRY_CONTENT_CHARS + 1),
    },
    runCtx,
  );

  assert.equal(bigContent.ok, false);
  assert.match(bigContent.output, /16,000-character limit/);

  const bigData = await tool.run(
    {
      action: 'append',
      pad: 'notes',
      data: {payload: 'y'.repeat(MAX_SCRATCHPAD_ENTRY_DATA_CHARS)},
    },
    runCtx,
  );

  assert.equal(bigData.ok, false);
  assert.match(bigData.output, /16,000-character limit/);
});

test('scratchpad tool supports list_keys compact index and default limit 50', async () => {
  const store = new ScratchpadStore(new MemoryScratchpadStorage());
  const provider = scratchpadTools({store, actor: () => 'Scout'});
  const tool = provider.tools[SCRATCHPAD_TOOL]!;
  const runCtx = {} as never;

  const base = Date.now() - 60_000;

  for (let i = 0; i < 55; i++) {
    await store.upsertEntry(
      {
        padId: 'index-pad',
        key: `k-${String(i).padStart(2, '0')}`,
        content:
          `Line 1 of entry ${i}\nLine 2 with extra details ` + 'z'.repeat(120),
        data: {idx: i},
        actor: 'Scout',
      },
      base + i * 10,
    );
  }

  const res = await tool.run({action: 'list_keys', pad: 'index-pad'}, runCtx);
  assert.equal(res.ok, true);
  assert.equal(DEFAULT_SCRATCHPAD_LIST_KEYS_LIMIT, 50);
  assert.match(
    res.output,
    /- k-54 \(v1, by Scout, updated .*, expires .*, \d+c content, \d+c data\) \| Line 1 of entry 54 Line 2/,
  );

  assert.match(res.output, /…/);
  assert.match(
    res.output,
    /Truncated: showing 50 of 55 matching entries \(5 omitted/,
  );

  assert.ok(res.output.length <= MAX_SCRATCHPAD_READ_OUTPUT_CHARS);

  // Prefix filter on list_keys
  const filtered = await tool.run(
    {action: 'list_keys', pad: 'index-pad', prefix: 'k-0'},
    runCtx,
  );

  assert.equal(filtered.ok, true);
  assert.doesNotMatch(filtered.output, /Truncated:/);
  assert.match(filtered.output, /- k-09 /);
  assert.doesNotMatch(filtered.output, /- k-10 /);
});

test('scratchpad tool supports create_pad with custom TTL, rejects >7d, and updates system prompt', async () => {
  const store = new ScratchpadStore(new MemoryScratchpadStorage());
  const provider = scratchpadTools({store, actor: () => 'Coordinator'});
  const tool = provider.tools[SCRATCHPAD_TOOL]!;
  const runCtx = {} as never;

  // Reject > 7 days and <= 0
  const tooLong = await tool.run(
    {action: 'create_pad', pad: 'bad-pad', padTtlHours: 169},
    runCtx,
  );

  assert.equal(tooLong.ok, false);
  assert.match(tooLong.output, /7 days/);

  const zero = await tool.run(
    {action: 'create_pad', pad: 'bad-pad', padTtlMs: 0},
    runCtx,
  );

  assert.equal(zero.ok, false);

  // Create pad with 6h TTL
  const created = await tool.run(
    {
      action: 'create_pad',
      pad: 'sprint-handoff',
      padTitle: 'Sprint Handoff',
      padTtlHours: 6,
    },
    runCtx,
  );

  assert.equal(created.ok, true);
  assert.match(created.output, /TTL: 6h/);

  const pad = await store.getPad('sprint-handoff');
  assert.equal(pad?.ttlMs, 6 * 60 * 60 * 1000);

  // list_pads surfaces TTL
  const padsOut = await tool.run({action: 'list_pads'}, runCtx);
  assert.equal(padsOut.ok, true);
  assert.match(padsOut.output, /sprint-handoff .*TTL 6h/);

  // Write inherits 6h pad TTL; optional per-entry ttlHours overrides (still capped at 7d)
  const w1 = await tool.run(
    {
      action: 'write',
      pad: 'sprint-handoff',
      key: 'a',
      content: 'inherits 6h',
    },
    runCtx,
  );

  assert.equal(w1.ok, true);
  const e1 = (await store.readEntries({padId: 'sprint-handoff', key: 'a'}))[0]!;
  assert.equal(e1.expiresAt - e1.updatedAt, 6 * 60 * 60 * 1000);

  const badOverride = await tool.run(
    {
      action: 'write',
      pad: 'sprint-handoff',
      key: 'b',
      content: 'too long',
      ttlMs: MAX_SCRATCHPAD_TTL_MS + 1,
    },
    runCtx,
  );

  assert.equal(badOverride.ok, false);
  assert.match(badOverride.output, /7 days/);

  const w2 = await tool.run(
    {
      action: 'write',
      pad: 'sprint-handoff',
      key: 'b',
      content: 'override 24h',
      ttlHours: 24,
    },
    runCtx,
  );

  assert.equal(w2.ok, true);
  const e2 = (await store.readEntries({padId: 'sprint-handoff', key: 'b'}))[0]!;
  assert.equal(e2.expiresAt - e2.updatedAt, 24 * 60 * 60 * 1000);

  // System prompt section clarifies boundary with Long-term memory and index-first reads
  const section = provider.sections?.find(s => s.title === 'Shared scratchpad');
  assert.ok(section?.body);
  assert.match(section.body, /short-lived/i);
  assert.match(section.body, /Long-term memory/i);
  assert.match(section.body, /list_keys/);
});
