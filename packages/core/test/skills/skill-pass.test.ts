import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {
  MemoryChange,
  MemoryEntry,
  MemoryScope,
  MemoryStore,
} from '@n8n-loop/protocol';
import {MockLanguageModelV4} from 'ai/test';

import {rollbackTarget, skillPass} from '../../src/intelligence/skills/pass.ts';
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
            confirmed: true,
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
    scope: {kind: 'project', projectId: 'p'} as MemoryScope,
  };
}

test('a version is rolled back only with enough uses of both and a clearly lower success rate', () => {
  const runs = (v: number, used: number, corrected: number): SkillRun[] => [
    ...Array.from({length: used}, () => ({
      at: 1,
      threadId: 't',
      version: v,
      outcome: 'used' as const,
    })),
    ...Array.from({length: corrected}, () => ({
      at: 1,
      threadId: 't',
      version: v,
      outcome: 'corrected' as const,
    })),
  ];

  assert.equal(rollbackTarget([...runs(1, 4, 0), ...runs(2, 1, 4)], 2), 1);
  // Too few uses of the new version to judge.
  assert.equal(
    rollbackTarget([...runs(1, 4, 0), ...runs(2, 0, 4)], 2),
    undefined,
  );

  // Worse, but not by enough.
  assert.equal(
    rollbackTarget([...runs(1, 4, 1), ...runs(2, 3, 2)], 2),
    undefined,
  );
});

test('notes and corrections are folded into the steps, facts go to memory, when the check against real cases passes', async () => {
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

  await store.addEval('deploy', {
    at: 1,
    threadId: 't',
    task: 'Deploy to staging',
    outcome: 'used',
  });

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
  // The notes are shown to the model as data, the steps as they are.
  assert.match(
    JSON.stringify(m.doGenerateCalls[0]?.prompt),
    /smoke test after deploying/,
  );
});

test('an update that does worse on real cases is not saved', async () => {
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

  const {memoryModel} = model([
    {
      update: true,
      description: '',
      body: '1. pnpm deploy --no-build',
      notes: '',
      facts: [],
      reason: 'Faster.',
    },
    {verdicts: [{case: 1, verdict: 'worse'}]},
  ]);

  await skillPass({store, model: memoryModel, runId: 'r'});
  assert.doesNotMatch(store.texts.get('deploy')!, /no-build/);
  // The notes stay for a later pass.
  assert.match(await store.notes('deploy'), /Skip the build/);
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

test('unconfirmed claims and pinned rules cannot supply a learned skill', async () => {
  const {m, memoryModel} = model([]);
  const mem = memory([
    {text: 'Step one'},
    {text: 'Step two'},
    {text: 'Step three'},
    {text: 'Step four'},
    {text: 'Indirect claim', confirmed: false},
    {text: 'Legacy claim', confirmed: undefined},
    {text: 'Pinned rule', pinned: true},
  ]);

  await skillPass({
    store: fakeStore(),
    model: memoryModel,
    runId: 'r',
    memory: mem,
  });

  assert.equal(m.doGenerateCalls.length, 0);
  assert.deepEqual(mem.applied, []);
});

test('with nothing to fold and no corrections, no model is called', async () => {
  const store = fakeStore();
  await store.writeSkill(
    'deploy',
    {description: 'Deploys.', body: '1. pnpm deploy'},
    {actor: 'user'},
  );

  const {m, memoryModel} = model([]);
  const result = await skillPass({store, model: memoryModel, runId: 'r'});
  assert.equal(result.calls, 0);
  assert.equal(m.doGenerateCalls.length, 0);
});
