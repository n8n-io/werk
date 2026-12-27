import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {issueService} from '../src/issues/issue-service.js';
import {mapPlainThread, plainResolver} from '../src/link-previews/plain.js';
import type {StoredThreadMeta} from '../src/stores/workspace/types.js';
import {
  extractPlainRefs,
  parsePlainRef,
  parsePlainThreadRecord,
  TODO_ADAPTERS,
} from '../src/todos/adapters.js';
import {SOURCE_META} from '../src/todos/capabilities.js';

describe('Plain ref parsing & extraction', () => {
  it('parses Plain URLs, th_ IDs, and T-NNN short refs without inventing colliding T- keys', () => {
    assert.deepEqual(
      parsePlainRef(
        'https://app.plain.com/workspace/w_abc/thread/th_01JXYZ999',
      ),
      {id: 'th_01JXYZ999', key: 'th_01JXYZ999'},
    );

    assert.deepEqual(parsePlainRef('th_01JABC1234567890'), {
      id: 'th_01JABC1234567890',
      key: 'th_…7890',
    });

    assert.deepEqual(parsePlainRef('T-482'), {id: 'T-482', key: 'T-482'});
    assert.equal(parsePlainRef('ENG-412'), null);
  });

  it('extracts deduped Plain refs from mixed branch/message text', () => {
    const refs = extractPlainRefs(
      'Investigating ENG-412 from https://app.plain.com/workspace/w_1/thread/th_01JABC999 and T-482 (also th_01JABC999)',
    );

    assert.deepEqual(refs, [
      {id: 'th_01JABC999', key: 'th_01JABC999'},
      {id: 'T-482', key: 'T-482'},
    ]);
  });
});

describe('Plain adapter safety & parsing', () => {
  it('rejects error/empty payloads instead of fabricating fake threads', () => {
    assert.equal(
      parsePlainThreadRecord({error: 'Thread not found'}, 'th_1'),
      null,
    );

    assert.equal(parsePlainThreadRecord({thread: null}, 'th_1'), null);
    assert.equal(parsePlainThreadRecord({data: {thread: null}}, 'th_1'), null);
    assert.equal(parsePlainThreadRecord({}, 'th_1'), null);
  });

  it('unwraps data.thread, extracts labelType.name labels, and parses updatedAt', () => {
    const rec = parsePlainThreadRecord({
      data: {
        thread: {
          id: 'th_01JABC999',
          ref: 'T-482',
          title: 'Webhook retries stall after 429',
          status: 'TODO',
          labels: [{labelType: {name: 'webhooks'}}, {labelType: {name: 'bug'}}],
          updatedAt: '2026-12-20T10:00:00.000Z',
        },
      },
    });

    assert.ok(rec);
    assert.deepEqual(rec.labels, ['webhooks', 'bug']);
    assert.equal(rec.updatedAt, Date.parse('2026-12-20T10:00:00.000Z'));
  });

  it('never falls back to customer-facing reply tools in postComment', async () => {
    const calls: string[] = [];
    const fakeMcp = {
      server: () => ({
        tools: [{name: 'replyToThread'}, {name: 'getThread'}],
      }),
      callToolRaw: async (_srv: string, tool: string) => {
        calls.push(tool);

        return {ok: true, text: '{}'};
      },
    } as never;

    const res = await TODO_ADAPTERS.plain.postComment!(
      fakeMcp,
      SOURCE_META.plain.defaultConfig,
      {
        externalId: 'th_01JABC999',
        title: 'Test',
        completed: false,
        updatedAt: 1,
      },
      'Internal agent note',
    );

    assert.equal(res.ok, false);
    assert.deepEqual(calls, []);
  });

  it('throws on transient fetchById errors and returns null on search miss', async () => {
    const transientMcp = {
      server: () => ({tools: [{name: 'get_thread'}]}),
      callToolRaw: async () => ({ok: false, error: '503 Service Unavailable'}),
    } as never;

    await assert.rejects(() =>
      TODO_ADAPTERS.plain.fetchById!(
        transientMcp,
        SOURCE_META.plain.defaultConfig,
        'th_01JABC999',
      ),
    );

    const searchMissMcp = {
      server: () => ({tools: [{name: 'search_threads'}]}),
      callToolRaw: async () => ({
        ok: true,
        text: JSON.stringify({
          threads: [{id: 'th_UNRELATED', title: 'Other thread'}],
        }),
      }),
    } as never;

    const miss = await TODO_ADAPTERS.plain.fetchById!(
      searchMissMcp,
      SOURCE_META.plain.defaultConfig,
      'th_01JABC999',
    );

    assert.equal(miss, null);
  });
});

describe('Plain link preview resolver', () => {
  it('maps Plain MCP thread payloads cleanly', () => {
    const preview = mapPlainThread(
      {
        id: 'th_01JABC999',
        ref: 'T-482',
        title: 'Webhook retries stall after 429',
        status: 'TODO',
        priority: 1,
        customer: {
          fullName: 'Maya Chen',
          company: {name: 'Acme Cloud'},
          tier: {name: 'Enterprise'},
        },
        labels: [{labelType: {name: 'webhooks'}}],
      },
      {
        key: 'th_01JABC999',
        url: 'https://app.plain.com/workspace/w_acme/thread/th_01JABC999',
      },
    );

    assert.ok(preview);
    assert.equal(preview.source, 'plain');
    assert.equal(preview.kind, 'thread');
    assert.equal(preview.key, 'T-482');
    assert.equal(preview.customer, 'Maya Chen');
    assert.equal(preview.company, 'Acme Cloud');
    assert.equal(preview.priority, 'High');
  });

  it('returns unsupported when Plain MCP is not connected', async () => {
    const res = await plainResolver.fetch(
      undefined,
      {
        source: 'plain',
        kind: 'thread',
        key: 'th_01JABC999',
        url: 'https://app.plain.com/workspace/w_acme/thread/th_01JABC999',
      },
      new AbortController().signal,
    );

    assert.deepEqual(res, {state: 'unsupported'});
  });
});

describe('Multi-task linking & backward compatibility', () => {
  function makeHarness(initial: StoredThreadMeta) {
    let thread: StoredThreadMeta = {...initial};
    let broadcasts = 0;
    const svc = issueService({
      store: {
        project: () => undefined,
        threads: () => [thread],
        thread: (id: string) => (id === thread.id ? thread : undefined),
        updateThread: (_id: string, patch: Partial<StoredThreadMeta>) => {
          thread = {...thread, ...patch};
        },
        worktree: () => undefined,
      } as never,
      mcp: () => undefined,
      todos: {
        linearServer: () => null,
        plainServer: () => null,
        getTask: () => null,
        snapshot: () => ({tasks: [], sources: [], updatedAt: 0}),
      } as never,
      threadFirstMessage: async () => '',
      broadcastWorkspace: () => {
        broadcasts += 1;
      },
      projectKey: () => 'proj',
      loadCache: async () => null,
      saveCache: async () => {},
    } as never);

    return {
      svc,
      getThread: () => thread,
      getBroadcasts: () => broadcasts,
    };
  }

  it('preserves legacy thread.issue while adding Plain URL and T-NNN links', async () => {
    // Legacy thread created before thread.links existed
    const {svc, getThread} = makeHarness({
      id: 't1',
      projectId: 'p1',
      title: 'Legacy thread',
      createdAt: 1,
      updatedAt: 1,
      issue: {id: 'ENG-412', source: 'user'},
    } as StoredThreadMeta);

    await svc.linkThreadTask('t1', {
      ref: 'https://app.plain.com/workspace/w_acme/thread/th_01JABC9999',
    });

    await svc.linkThreadTask('t1', {ref: 'T-467'});

    const t = getThread();
    assert.equal(t.issue?.id, 'ENG-412');
    const activePlain = (t.links ?? []).filter(
      l => l.source === 'plain' && !l.unlinked,
    );

    assert.deepEqual(
      activePlain.map(l => ({id: l.id, key: l.key})),
      [
        {id: 'th_01JABC9999', key: 'th_01JABC9999'},
        {id: 'T-467', key: 'T-467'},
      ],
    );
  });

  it('unlinks Plain tasks with tombstones without touching Linear, and unlinks Linear without touching Plain', async () => {
    const {svc, getThread} = makeHarness({
      id: 't2',
      projectId: 'p1',
      title: 'Multi-linked thread',
      createdAt: 1,
      updatedAt: 1,
      issue: {id: 'ENG-412', source: 'user', provider: 'linear'},
      links: [
        {source: 'linear', id: 'ENG-412', key: 'ENG-412', origin: 'user'},
        {source: 'plain', id: 'th_01JABC9999', key: 'T-9999', origin: 'user'},
        {source: 'plain', id: 'T-467', key: 'T-467', origin: 'user'},
      ],
    } as StoredThreadMeta);

    await svc.unlinkThreadTask('t2', 'plain', 'T-467');
    let t = getThread();
    assert.equal(t.issue?.id, 'ENG-412');
    const tombstone = t.links?.find(
      l => l.source === 'plain' && l.id === 'T-467',
    );

    assert.equal(tombstone?.unlinked, true);
    assert.equal(tombstone?.key, 'T-467');
    assert.equal(
      t.links?.find(l => l.source === 'plain' && l.id === 'th_01JABC9999')
        ?.unlinked,
      undefined,
    );

    await svc.unlinkThreadTask('t2', 'linear', 'ENG-412');
    t = getThread();
    assert.equal(t.issue?.id, null);
    assert.equal(
      t.links?.filter(l => l.source === 'plain' && !l.unlinked).length,
      1,
    );
  });
});
