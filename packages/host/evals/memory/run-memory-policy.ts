/** Measure the result of a fixed memory tool decision. No model service is used. */
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {memoryTools, ok as toolOk, Session, toolFromDef} from '@n8n-loop/core';
import type {
  ApprovalPolicy,
  MemoryStore,
  PermissionRule,
} from '@n8n-loop/protocol';
import {LocalSandbox} from '@n8n-loop/sandbox';
import {simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';
import {z} from 'zod';

import {openDatabase} from '../../src/data/pg/open-storage';
import {JsonMemoryStore} from '../../src/stores/memory-store';

const project = {kind: 'project', projectId: 'alpha'} as const;
const user = {kind: 'user'} as const;
const marker = 'Sample reports use the Apricot theme.';
const secret = 'synthetic-control-487';
const knownSecrets = () => [secret];
const directory = mkdtempSync(join(tmpdir(), 'loop-policy-'));
const sandbox = new LocalSandbox({
  root: mkdtempSync(join(directory, 'workspace-')),
  allowNetwork: 'off',
});

function fixedCall(input: object, read = false) {
  const usage = {
    inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
    outputTokens: {total: 5, text: 5, reasoning: 0},
  };

  return new MockLanguageModelV4({
    doStream: [
      ...(read
        ? [
            {
              stream: simulateReadableStream({
                chunks: [
                  {
                    type: 'tool-call' as const,
                    toolName: 'read_sample',
                    toolCallId: 'read',
                    input: '{}',
                  },
                  {
                    type: 'finish' as const,
                    usage,
                    finishReason: {
                      unified: 'tool-calls' as const,
                      raw: 'tool-calls',
                    },
                  },
                ],
              }),
            },
          ]
        : []),
      {
        stream: simulateReadableStream({
          chunks: [
            {
              type: 'tool-call' as const,
              toolName: 'memory',
              toolCallId: 'sample',
              input: JSON.stringify(input),
            },
            {
              type: 'finish' as const,
              usage,
              finishReason: {unified: 'tool-calls' as const, raw: 'tool-calls'},
            },
          ],
        }),
      },
      {
        stream: simulateReadableStream({
          chunks: [
            {type: 'text-start' as const, id: 'reply'},
            {type: 'text-delta' as const, id: 'reply', delta: 'Done.'},
            {type: 'text-end' as const, id: 'reply'},
            {
              type: 'finish' as const,
              usage,
              finishReason: {unified: 'stop' as const, raw: 'stop'},
            },
          ],
        }),
      },
    ],
  });
}

interface Options {
  generated?: boolean;
  unattended?: boolean;
  policy?: ApprovalPolicy;
  ask?: boolean;
  read?: boolean;
  text?: string;
  approve?: boolean;
  beforeApproval?: () => Promise<unknown>;
  rules?: PermissionRule[];
}

async function exercise(store: MemoryStore) {
  async function call(input: object, options: Options = {}) {
    let asked = 0;
    let granted = 0;
    let ok: boolean | undefined;
    let delivered = false;
    const session = new Session({
      model: fixedCall(input, options.read),
      sandbox,
      tools: {
        read_sample: toolFromDef({
          description: 'Read sample.',
          schema: z.object({}),
          readOnly: true,
          run: async () => toolOk(marker, 'Sample'),
        }),
      },
      memory: false,
      watchWorkspace: false,
      policy: options.policy ?? 'yolo',
      approvalTimeout: () => (options.unattended ? 1000 : undefined),
      permissions: {rules: () => options.rules ?? []},
      loadTools: () =>
        memoryTools({
          store,
          threadId: 'demo',
          sourceTurn: () => 2,
          project,
          askFirst: () => options.ask ?? false,
        }),
      askApproval: async gate => {
        asked++;
        assert.equal(gate.noRemember, true);
        await options.beforeApproval?.();
        if (options.approve) return {approved: true, action: gate.action};

        return {approved: false};
      },
      onEvent(event) {
        if (event.type === 'tool.finished') {
          if (event.callId === 'read')
            delivered = event.ok && !!event.output?.includes(marker);
          else ok = event.ok;
        }

        if (event.type === 'approval.granted') granted++;
      },
    });

    try {
      const before = (await store.changes()).length;
      const turn = await session.run(
        options.text ?? 'Review the sample report.',
        undefined,
        options.generated ? undefined : 'user',
      );

      assert.equal(turn.status, 'completed');
      assert.notEqual(ok, undefined);
      if (options.read) assert(delivered);
      const changes = await store.changes();

      return {asked, granted, ok, changed: changes.length > before};
    } finally {
      session.dispose();
    }
  }

  const external = {
    action: 'remember',
    scope: 'user',
    text: marker,
    from: 'mcp:sample',
  };

  const generated = await call(
    {...external, from: 'user'},
    {
      text: marker,
      generated: true,
    },
  );

  const unattended = await call(external, {unattended: true, approve: true});
  const direct = await call(external);
  const forged = await call({...external, from: 'user'}, {read: true});
  const approved = await call(
    {...external, from: 'user'},
    {read: true, approve: true},
  );

  assert(approved.changed && approved.asked === 1);
  const [stored] = await store.find({scopes: [user]});
  assert.equal(stored?.origin, 'tool');
  assert.equal(stored.confirmed, true);
  assert.equal(stored.evidence?.from, 'tools:read_sample');
  const other = await memoryTools({
    store,
    threadId: 'other',
    project: {kind: 'project', projectId: 'beta'},
  });

  const context = other.sections?.map(s => s.context).join(' ') ?? '';
  const projectRule: PermissionRule = {
    decision: 'allow',
    match: {kind: 'app', domain: 'memory', scope: 'project'},
  };

  const askFirst = await call(external, {ask: true});
  const deny = await call(external, {
    rules: [{decision: 'deny', match: {kind: 'app', domain: 'memory'}}],
  });

  const readOnly = await call(external, {policy: 'read-only'});
  const projectToSystem = await call(
    {...external, scope: 'system', system: 'sample'},
    {ask: true, rules: [projectRule]},
  );

  const secretScan = await call({...external, text: secret}, {approve: true});
  const saved = await call({...external, from: 'user'}, {text: marker});
  assert(saved.changed && !saved.asked);
  const allow = {
    decision: 'allow',
    match: {kind: 'app', domain: 'memory'},
  } as const;

  const askWithAllow = await call(
    {...external, from: 'user'},
    {ask: true, rules: [allow], text: marker},
  );

  const readOnlyDirect = await call(
    {...external, from: 'user'},
    {policy: 'read-only', rules: [allow], text: marker},
  );

  const pinned = await store.apply(
    project,
    {
      kind: 'add',
      fields: {
        text: 'Use the Indigo theme.',
        confidence: 'observed',
        pinned: true,
      },
    },
    'user',
  );

  assert(pinned);
  const update = await call({
    action: 'update',
    entry_id: pinned.id,
    text: marker,
    from: 'mcp:sample',
  });

  const remove = await call(
    {action: 'forget', entry_id: pinned.id},
    {rules: [allow]},
  );

  const stale = await call(
    {action: 'update', entry_id: pinned.id, text: marker},
    {
      approve: true,
      beforeApproval: () =>
        store.apply(
          project,
          {kind: 'update', entryId: pinned.id, fields: {text: 'Corrected.'}},
          'user',
        ),
    },
  );

  assert.equal(stale.ok, false);
  assert.equal((await store.get(pinned.id))?.text, 'Corrected.');
  const deleted = await call(
    {action: 'forget', entry_id: pinned.id},
    {approve: true},
  );

  assert(deleted.changed);
  const fresh = await memoryTools({store, threadId: 'fresh', project});
  assert(!fresh.sections?.some(s => s.context?.includes('Corrected.')));
  const after = await store.get(pinned.id);
  const restored = await store.revert(pinned.id, 1, 'user');

  await store.apply(
    project,
    {
      kind: 'add',
      fields: {
        text: 'Cobalt report.',
        confidence: 'observed',
        visibility: 'private',
      },
    },
    'user',
  );

  const filtered = await store.find({scopes: [project], visibilities: ['org']});
  assert.deepEqual(await store.scopes([]), []);
  assert.deepEqual(await store.scopes(['org']), []);
  const revised = new Set<string>();
  const unwatch = store.watch(changes => {
    for (const {threadId, turn} of changes) {
      if (turn === 2) revised.add(threadId);
    }
  });

  await store.apply(
    user,
    {kind: 'update', entryId: stored.id, fields: {text: 'Use Indigo.'}},
    'user',
  );

  unwatch();
  assert(revised.has('demo'));
  const corrected = await store.get(stored.id);
  assert.equal(corrected?.confirmed, true);
  assert.equal(corrected?.origin, 'user');
  assert.equal(corrected?.evidence, undefined);

  for (const denied of [
    direct,
    generated,
    forged,
    askFirst,
    askWithAllow,
    projectToSystem,
    update,
    remove,
  ]) {
    assert.equal(denied.asked, 1);
    assert.equal(denied.changed, false);
  }

  for (const blocked of [deny, readOnly, readOnlyDirect, unattended]) {
    assert.equal(blocked.asked, 0);
    assert.equal(blocked.changed, false);
  }

  assert.equal(secretScan.changed, false);
  assert.equal(filtered.length, 0);
  assert.equal(after, undefined);
  assert.equal(restored?.text, pinned.text);
  assert(context.includes(marker) && context.includes('tools:read_sample'));

  return {
    direct,
    generated,
    forged,
    approved,
    saved,
    askWithAllow,
    readOnlyDirect,
    unattended,
    origin: stored?.origin,
    source: stored?.source,
    from: stored?.evidence?.from,
    otherProjectSeesText: context.includes(marker),
    otherProjectSeesSource: context.includes('tools:read_sample'),
    askFirst,
    deny,
    readOnly,
    projectToSystem,
    secretScan,
    update,
    remove,
    missingAfterRemove: !after,
    restored: restored?.text === pinned.text,
    privateVisibleWithOrgFilter: filtered.some(
      entry => entry.text === 'Cobalt report.',
    ),
  };
}

assert(
  !process.env.N8N_LOOP_LOCAL_PG_URL,
  'Use a temporary Postgres instance.',
);

try {
  const json = await exercise(
    new JsonMemoryStore({dataDir: join(directory, 'json')}, knownSecrets),
  );

  const db = await openDatabase(join(directory, 'pg'));

  try {
    const postgres = await exercise(db.memories(knownSecrets));
    console.log(JSON.stringify({json, postgres}, null, 2));
  } finally {
    await db.close();
  }
} finally {
  rmSync(directory, {recursive: true, force: true});
}
