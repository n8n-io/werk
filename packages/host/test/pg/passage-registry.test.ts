import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {test} from 'node:test';

import {memoryTools} from '@n8n-loop/core';
import {MockLanguageModelV4} from 'ai/test';

import {callsStep, tempSandbox, textStep} from '../../../core/test/helpers.ts';
import {LOCAL_PG_URL_ENV} from '../../src/data/pg/local-pg';
import {openStorage} from '../../src/data/pg/open-storage';
import {isPgStorage} from '../../src/data/pg/pg-storage';
import {canReadEvidence} from '../../src/memory/evidence';
import {passageTools} from '../../src/memory/passage-search';
import {SettingsStore} from '../../src/stores/settings-store';
import {WorkspaceStore} from '../../src/stores/workspace-store';
import {ThreadRegistry} from '../../src/threads/thread-registry';
import {testEnv} from '../host-env.ts';

// Real stores, registry and Session tool dispatch. Only the model and bot
// directory are scripted. No desktop composition or credentials.
test('registry saves, discovers, evicts and reopens evidence; revocation wins', async t => {
  assert.ok(!process.env[LOCAL_PG_URL_ENV]?.trim());
  const {dir, sandbox} = tempSandbox();
  const {storage} = await openStorage(dir, true);
  assert.ok(isPgStorage(storage));
  const db = storage;
  const store = await WorkspaceStore.open(null, dir, {threadLog: db.threadLog});
  const project = store.createProject({
    name: 'ordinary',
    sources: [{kind: 'folder', path: dir}],
  });

  const source = store.createThread(project.id, 'Source');
  const caller = store.createThread(project.id, 'Caller');
  const quote = 'Harbor project uses the blue cluster.';
  let blocked = false;
  const bots = {
    ofProject: () => false,
    ofThread: (id: string) => blocked && id === source.id,
  };

  let step = 0;
  let token = '';
  const model = new MockLanguageModelV4({
    doStream: async ({prompt}) => {
      const n = step++;
      if (n === 0) return textStep('Noted.');
      if (n === 1)
        return callsStep([
          'memory',
          {action: 'search', query: 'Harbor', passages: 'user'},
          'locate',
        ]);
      const last = prompt.at(-1);
      const part = last?.role === 'tool' ? last.content[0] : undefined;
      assert.ok(part?.type === 'tool-result');

      if (n === 4) {
        assert.doesNotMatch(JSON.stringify(part), /blue cluster/);
        assert.match(JSON.stringify(part), /unavailable/i);

        return textStep('Unavailable.');
      }

      assert.ok(part.output.type === 'text');

      if (n === 2) {
        const hits = JSON.parse(part.output.value).passages;
        assert.equal(hits.length, 1);
        assert.equal(hits[0].threadId, source.id);
        assert.equal(hits[0].quote, quote);
        assert.ok(Date.parse(hits[0].saidAt) > 0);
        token = hits[0].token;
        registry.discard(source.id);
      } else {
        assert.equal(n, 3);
        assert.equal(JSON.parse(part.output.value).quote, quote);
        blocked = true;
      }

      return callsStep(['read_history', {evidence: token}, `open-${n}`]);
    },
  });

  const registry: ThreadRegistry = new ThreadRegistry({
    settings: await SettingsStore.open(testEnv(dir)),
    store,
    runtime: () =>
      ({model, sandbox, inputs: {image: true, pdf: false}}) as never,
    evidenceLog: db.threadLog,
    canReadEvidence: (from, id, version) => {
      const origin = registry.passageOrigin(from);

      return (
        canReadEvidence(store, bots, from, id) &&
        origin(from) &&
        origin(id, version)
      );
    },
    extraTools: async (_, id) => {
      const pair = passageTools({
        caller: id,
        log: db.threadLog,
        store,
        bots,
        ordinary: registry.passageOrigin(id),
        current: () => registry.liveSession(id)?.history ?? [],
      });

      return memoryTools({
        threadId: id,
        store: db.memories(() => []),
        project: {kind: 'repo', remote: 'example.org/demo'},
        searchPassages: pair.searchPassages,
      });
    },
    onEvent: () => {},
    onTurnFinished: () => {},
    onStatusChanged: () => {},
    onThreadChanged: () => {},
    onTurnWithdrawn: () => {},
  });

  t.after(async () => {
    await registry.shutdown();
    await store.file.flush();
    await db.close();
    rmSync(dir, {recursive: true, force: true});
  });

  const first = await registry.session(source.id);
  assert.equal((await first.run(quote)).status, 'completed');
  await first.settled();
  await registry.flush();
  const raw = await db.threadLog.passageTurns([source.id], {
    query: 'Harbor',
    mode: 'user',
  });

  assert.equal(
    raw.turns.length,
    1,
    JSON.stringify({
      incomplete: raw.incomplete,
      events: registry.cachedEvents(source.id).map(e => e.type),
      status: registry.status(source.id),
    }),
  );

  assert.ok(canReadEvidence(store, bots, caller.id, source.id));
  const next = await registry.session(caller.id);
  const result = await next.run('Check the latest configuration');
  assert.equal(result.text, 'Unavailable.', result.error);
  assert.equal(step, 5);
  await next.settled();
});
