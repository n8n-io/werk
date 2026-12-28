import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  MemoryChange,
  MemoryEntry,
  MemoryScope,
  MemoryStore,
} from '@n8n-werk/protocol';
import {MockLanguageModelV4} from 'ai/test';

import {skillPass} from '../../src/intelligence/skills/pass.ts';
import {
  composeSkill,
  type LearnedSkills,
  type SkillEval,
  type SkillRevision,
  type SkillRun,
} from '../../src/skills/learned.ts';

/** Learned skills in memory, enough for the pass. */
function fakeStore(): LearnedSkills & {texts: Map<string, string>} {
  const texts = new Map<string, string>();
  const notes = new Map<string, string>();
  const history = new Map<string, SkillRevision[]>();
  const runs = new Map<string, SkillRun[]>();
  const evals = new Map<string, SkillEval[]>();
  const files = new Map<string, Map<string, string>>();
  const version = (n: string) =>
    history
      .get(n)
      ?.filter(r => r.file === 'SKILL.md')
      .at(-1)?.version ?? 0;

  const record = (
    n: string,
    file: string,
    before: string | null,
    after: string | null,
    v: number,
  ) =>
    history.set(n, [
      ...(history.get(n) ?? []),
      {
        id: String(Math.random()),
        skill: n,
        file,
        before,
        after,
        actor: 'user',
        at: Date.now(),
        version: v,
      },
    ]);

  return {
    texts,
    dir: '/learned',
    stateDir: n => `/learned/.state/${n}`,
    names: async () => [...texts.keys()].sort(),
    read: async (n, f = 'SKILL.md') =>
      f === 'SKILL.md' ? texts.get(n) : files.get(n)?.get(f),
    files: async n => [...(files.get(n)?.keys() ?? [])],
    writeSkill: async (n, {description, body}) => {
      const text = composeSkill(n, description, body);
      record(n, 'SKILL.md', texts.get(n) ?? null, text, version(n) + 1);
      texts.set(n, text);

      return version(n);
    },
    writeFile: async (n, f, body) => {
      files.set(n, new Map([...(files.get(n) ?? []), [f, body]]));
    },
    removeFile: async () => {},
    remove: async n => void texts.delete(n),
    version: async n => version(n),
    notes: async n => notes.get(n) ?? '',
    addNote: async (n, t) => void notes.set(n, `${notes.get(n) ?? ''}- ${t}\n`),
    setNotes: async (n, t) => void notes.set(n, t),
    history: async n => history.get(n) ?? [],
    restore: async () => {},
    logRun: async (n, r) => void runs.set(n, [...(runs.get(n) ?? []), r]),
    runs: async n => runs.get(n) ?? [],
    addEval: async (n, e) => void evals.set(n, [...(evals.get(n) ?? []), e]),
    evals: async n => evals.get(n) ?? [],
    tracked: async () => [...texts.keys()],
  };
}

/** A model answering each call with the next of `answers`, as JSON. */
function model(answers: unknown[]) {
  let i = 0;
  const m = new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{type: 'text', text: JSON.stringify(answers[i++])}],
      finishReason: {unified: 'stop', raw: 'stop'},
      usage: {
        inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
        outputTokens: {total: 5, text: 5, reasoning: 0},
      },
      warnings: [],
    }),
  });

  return {m, memoryModel: {model: m}};
}

function memory(entries: Partial<MemoryEntry>[] = []) {
  const applied: MemoryChange[] = [];
  const store = {
    find: async () =>
      entries.map(
        (e, i) =>
          ({
            id: `m${i}`,
            topic: 'general',
            status: 'active',
            ...e,
          }) as MemoryEntry,
      ),
    apply: async (_s: MemoryScope, change: MemoryChange) => {
      applied.push(change);

      return null;
    },
  } as unknown as MemoryStore;

  return {
    store,
    applied,
    scope: {kind: 'workspace', workspaceId: 'p'} as MemoryScope,
  };
}

function steeredRun(): SkillRun {
  return {
    at: Date.now() + 1,
    threadId: 't',
    version: 1,
    outcome: 'corrected',
    steer: 'Change direction.',
  };
}

test('notes are folded into the steps and facts go to memory when the check against real cases passes', async () => {
  const store = fakeStore();
  await store.writeSkill(
    'deploy',
    {description: 'Deploys.', body: '1. pnpm deploy'},
    {actor: 'user'},
  );

  await store.setNotes(
    'deploy',
    '- Run the smoke test after deploying.\n- The deploy script lives in scripts/deploy.sh.',
    {actor: 'user'},
  );

  const run = steeredRun();
  await store.logRun('deploy', run);
  await store.addEval('deploy', {...run, task: 'Deploy to staging'});

  const mem = memory();
  const {m, memoryModel} = model([
    {
      update: true,
      description: '',
      body: '1. pnpm deploy\n2. pnpm smoke',
      notes: '',
      facts: ['The deploy script lives in scripts/deploy.sh.'],
      reason: 'Added the smoke test the notes asked for.',
    },
    {verdicts: [{case: 1, verdict: 'better'}]},
  ]);

  const result = await skillPass({
    store,
    model: memoryModel,
    runId: 'r',
    memory: mem,
  });

  assert.deepEqual(result.log, ['improved deploy']);
  assert.match(store.texts.get('deploy')!, /pnpm smoke/);
  assert.match(store.texts.get('deploy')!, /description: "Deploys\."/);
  assert.equal(await store.notes('deploy'), '');
  assert.equal(mem.applied[0]?.kind, 'add');
  assert.equal(result.calls, 2);
  const [improve, check] = m.doGenerateCalls.map(c => JSON.stringify(c.prompt));
  assert.ok(improve && check);
  assert.match(improve, /smoke test after deploying/);
  assert.doesNotMatch(improve, /Deploy to staging|Change direction|corrected/);
  assert.match(check, /Deploy to staging/);
  assert.doesNotMatch(check, /Change direction|corrected/);
});

test('an update needs exactly one non-regressing verdict per case', async () => {
  const store = fakeStore();
  await store.writeSkill(
    'deploy',
    {description: 'Deploys.', body: '1. pnpm deploy'},
    {actor: 'user'},
  );

  await store.setNotes('deploy', '- Skip the build.', {actor: 'user'});
  await store.addEval('deploy', {
    at: 1,
    threadId: 't',
    task: 'Deploy',
    outcome: 'used',
  });

  await store.addEval('deploy', {
    at: 2,
    threadId: 't',
    task: 'Deploy to production',
    outcome: 'used',
  });

  const update = {
    update: true,
    description: '',
    body: '1. pnpm deploy --no-build',
    notes: '',
    facts: [],
    reason: 'Faster.',
  };

  const second = {case: 2, verdict: 'better'};

  for (const verdicts of [
    [second],
    [second, second],
    [second, {case: 3, verdict: 'better'}],
    [second, {case: 1, verdict: 'worse'}],
  ]) {
    const {memoryModel} = model([update, {verdicts}]);
    const result = await skillPass({store, model: memoryModel, runId: 'r'});
    assert.equal(result.calls, 2);
    assert.equal(await store.version('deploy'), 1);
    assert.match(await store.notes('deploy'), /Skip the build/);
  }
});

test('a procedure spread over memory entries becomes a skill, and the entries it replaces go stale', async () => {
  const store = fakeStore();
  const mem = memory([
    {text: 'Release: bump the version with pnpm version.'},
    {text: 'Release: run pnpm build:desktop before tagging.'},
    {text: 'Release: push the tag to trigger the publish workflow.'},
    {text: 'Prefers short commit messages.'},
    {text: 'Uses oxfmt for formatting.'},
  ]);

  const {memoryModel} = model([
    {
      skills: [
        {
          name: 'release',
          description: 'Cut a desktop release.',
          body: '1. pnpm version\n2. pnpm build:desktop\n3. git push --tags',
          entryIds: ['m0', 'm1', 'm2'],
          reason: 'Three entries describe one release procedure.',
        },
      ],
    },
  ]);

  const result = await skillPass({
    store,
    model: memoryModel,
    runId: 'r',
    memory: mem,
  });

  assert.deepEqual(result.log, ['created release from memory']);
  assert.match(store.texts.get('release')!, /build:desktop/);
  assert.deepEqual(
    mem.applied.map(c =>
      c.kind === 'update' ? [c.entryId, c.status] : c.kind,
    ),
    [
      ['m0', 'stale'],
      ['m1', 'stale'],
      ['m2', 'stale'],
    ],
  );
});

test('steering alone does not trigger improvement', async () => {
  const store = fakeStore();
  await store.writeSkill(
    'deploy',
    {description: 'Deploys.', body: '1. pnpm deploy'},
    {actor: 'user'},
  );

  await store.logRun('deploy', steeredRun());

  const {m, memoryModel} = model([]);
  const result = await skillPass({store, model: memoryModel, runId: 'r'});
  assert.equal(result.calls, 0);
  assert.equal(m.doGenerateCalls.length, 0);
});
