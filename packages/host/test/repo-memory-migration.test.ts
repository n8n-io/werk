import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {MemoryScope} from '@n8n-werk/protocol';

import {moveRepoMemoryToProjects} from '../src/memory/repo-memory-migration.ts';
import {JsonMemoryStore} from '../src/stores/memory-store.ts';
import {scopeFolder, SkillStores} from '../src/stores/skill-store.ts';
import type {WorkspaceStore} from '../src/stores/workspace-store.ts';
import {testEnv} from './host-env.ts';

const add = (text: string) =>
  ({kind: 'add', fields: {text, confidence: 'observed'}}) as const;

test('memory kept by repository moves to the project, even after its remote changed', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-rescope-'));
  const memory = new JsonMemoryStore(testEnv(dir));
  const skills = new SkillStores(dir);

  const api: MemoryScope = {kind: 'repo', remote: 'github.com/acme/api'};
  const old: MemoryScope = {kind: 'repo', remote: 'github.com/me/old-web'};
  const lost: MemoryScope = {kind: 'repo', remote: 'github.com/x/gone'};

  await memory.apply(
    api,
    add('API tests run with pnpm test'),
    'user',
    undefined,
    'thread:t1',
  );

  await memory.apply(
    old,
    add('Web builds with vite'),
    'user',
    undefined,
    'thread:t2',
  );

  await memory.apply(
    old,
    add('Web deploys on fridays'),
    'user',
    undefined,
    'thread:t3',
  );

  await memory.apply(lost, add('Nobody knows'), 'user', undefined, 'thread:t9');

  mkdirSync(path.join(skills.root, scopeFolder(old), 'deploy'), {
    recursive: true,
  });

  writeFileSync(
    path.join(skills.root, scopeFolder(old), 'deploy', 'SKILL.md'),
    '# deploy',
  );

  // Web's current remote has learned skills of its own too: both end up with the project.
  const web: MemoryScope = {kind: 'repo', remote: 'github.com/acme/web'};
  mkdirSync(path.join(skills.root, scopeFolder(web), 'deploy'), {
    recursive: true,
  });

  writeFileSync(
    path.join(skills.root, scopeFolder(web), 'deploy', 'SKILL.md'),
    '# current deploy',
  );

  mkdirSync(path.join(skills.root, scopeFolder(web), 'release'), {
    recursive: true,
  });

  writeFileSync(
    path.join(skills.root, scopeFolder(web), 'release', 'SKILL.md'),
    '# release',
  );

  const projects = [
    {
      id: 'p-api',
      name: 'API',
      sources: [{repo: {remote: 'github.com/acme/api'}}],
    },
    // Its remote is now another one, so its old memory is found by the threads that wrote it.
    {
      id: 'p-web',
      name: 'Web',
      sources: [{repo: {remote: 'github.com/acme/web'}}],
    },
  ];

  const threads: Record<string, string> = {
    t1: 'p-api',
    t2: 'p-web',
    t3: 'p-web',
  };

  const store = {
    workspaces: projects,
    workspace: (id: string) => projects.find(p => p.id === id),
    thread: (id: string) =>
      threads[id] ? {id, workspaceId: threads[id]} : undefined,
  } as unknown as WorkspaceStore;

  const done = await moveRepoMemoryToProjects({memory, store, skills});
  assert.deepEqual(done, {moved: 3, remotes: 3});

  const of = async (scope: MemoryScope) =>
    (await memory.find({scopes: [scope]})).map(e => e.text).sort();

  assert.deepEqual(await of({kind: 'workspace', workspaceId: 'p-api'}), [
    'API tests run with pnpm test',
  ]);

  assert.deepEqual(await of({kind: 'workspace', workspaceId: 'p-web'}), [
    'Web builds with vite',
    'Web deploys on fridays',
  ]);

  assert.deepEqual(await of(old), []);
  // Moving isn't editing: entries keep their dates.
  const [webEntry] = await memory.find({
    scopes: [{kind: 'workspace', workspaceId: 'p-web'}],
    text: 'vite',
  });

  assert.ok(
    webEntry &&
      Date.now() - webEntry.updatedAt > 0 &&
      webEntry.updatedAt === webEntry.createdAt,
  );

  // What can't be placed stays where it was.
  assert.deepEqual(await of(lost), ['Nobody knows']);

  const webSkills = path.join(
    skills.root,
    scopeFolder({kind: 'workspace', workspaceId: 'p-web'}),
  );

  assert.ok(existsSync(path.join(webSkills, 'deploy', 'SKILL.md')));
  assert.ok(existsSync(path.join(webSkills, 'release', 'SKILL.md')));
  // The current repository's skill wins a clash; the old one's copy is left behind.
  assert.equal(
    readFileSync(path.join(webSkills, 'deploy', 'SKILL.md'), 'utf8'),
    '# current deploy',
  );

  assert.ok(
    existsSync(path.join(skills.root, scopeFolder(old), 'deploy', 'SKILL.md')),
  );

  assert.ok(!existsSync(path.join(skills.root, scopeFolder(web))));

  // Running again moves nothing.
  assert.deepEqual(await moveRepoMemoryToProjects({memory, store, skills}), {
    moved: 0,
    remotes: 0,
  });
});
