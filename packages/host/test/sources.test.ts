import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {
  migrateLegacySources,
  normalizeSources,
  sandboxMounts,
  sourceProblem,
  worktreeProblem,
} from '../src/sources.ts';

function dirs(...names: string[]) {
  const base = mkdtempSync(path.join(tmpdir(), 'loop-sources-'));

  return names.map(n => {
    const dir = path.join(base, n);
    mkdirSync(dir, {recursive: true});

    return dir;
  });
}

test('new folders get unique names and duplicates are dropped', () => {
  const [a, b] = dirs('one/app', 'two/app');
  const sources = normalizeSources(
    [
      {kind: 'folder', path: a!},
      {kind: 'folder', path: b!},
      {kind: 'folder', path: `${a}/`},
    ],
    [],
  );

  assert.deepEqual(
    sources.map(x => [x.name, x.kind === 'folder' ? x.path : x.url]),
    [
      ['app', a],
      ['app-2', b],
    ],
  );

  assert.notEqual(sources[0]!.id, sources[1]!.id);
});

test('existing sources keep their id and name when others are added or removed', () => {
  const [a, b, c] = dirs('x/app', 'y/app', 'z/app');
  const first = normalizeSources(
    [
      {kind: 'folder', path: a!},
      {kind: 'folder', path: b!},
    ],
    [],
  );

  // Drop the first "app", keep "app-2", add a third folder with the same base name.
  const second = normalizeSources(
    [
      {id: first[1]!.id, kind: 'folder', path: b!},
      {kind: 'folder', path: c!},
    ],
    first,
  );

  assert.deepEqual(second[0], first[1]);
  assert.equal(second[1]!.name, 'app');
});

test("folders become sandbox mounts and report when they're gone", () => {
  const [a] = dirs('repo');
  const sources = normalizeSources(
    [
      {kind: 'folder', path: a!},
      {kind: 'folder', path: `${a}-gone`},
    ],
    [],
  );

  assert.deepEqual(sandboxMounts(sources), [
    {name: 'repo', path: a},
    {name: 'repo-gone', path: `${a}-gone`},
  ]);

  assert.equal(sourceProblem(sources[0]!), null);
  assert.match(sourceProblem(sources[1]!) ?? '', /Folder not found/);
});

test('unbound folders synced from another computer do not report a broken path problem', () => {
  assert.equal(
    sourceProblem({id: 's1', kind: 'folder', name: 'app', path: ''}),
    null,
  );

  assert.match(
    worktreeProblem(
      {
        id: 'w1',
        createdAt: 1,
        repos: [{repoRoot: '', path: '', branch: 'feat', baseBranch: 'main'}],
      },
      [{id: 's1', kind: 'folder', name: 'app', path: ''}],
    ) ?? '',
    /another computer/,
  );
});

test('projects saved with folders migrate to sources, keeping names', () => {
  const migrated = migrateLegacySources({
    folders: [{name: 'core', path: '/work/core'}],
  });

  assert.equal(migrated?.length, 1);
  assert.deepEqual(
    {...migrated![0], id: undefined},
    {id: undefined, kind: 'folder', name: 'core', path: '/work/core'},
  );

  assert.equal(migrateLegacySources({sources: migrated!}), null);
});

test('projects saved with artifacts keep them as sources', () => {
  const saved = [
    {id: 'a', kind: 'folder' as const, name: 'core', path: '/work/core'},
  ];

  assert.deepEqual(migrateLegacySources({artifacts: saved}), saved);
});

test('sandboxMounts deduplicates folder sources sharing a name', () => {
  const [a] = dirs('bot-1');
  const mounts = sandboxMounts([
    {id: 's1', kind: 'folder', name: 'bot-1', path: ''},
    {id: 's2', kind: 'folder', name: 'bot-1', path: a!},
    {id: 's3', kind: 'folder', name: 'bot-1', path: a!},
  ]);

  assert.deepEqual(mounts, [{name: 'bot-1', path: a}]);
});

test('normalizeSources reuses an unbound folder source id by name instead of minting a duplicate', () => {
  const [a] = dirs('bot-1');
  const existing = [
    {id: 's1', kind: 'folder' as const, name: 'bot-1', path: ''},
  ];

  const normalized = normalizeSources([{kind: 'folder', path: a!}], existing);
  assert.deepEqual(normalized, [
    {id: 's1', kind: 'folder', name: 'bot-1', path: a!},
  ]);
});
