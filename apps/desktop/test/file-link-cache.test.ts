import assert from 'node:assert/strict';
import {beforeEach, describe, it} from 'node:test';

import {
  clearFileLinkCache,
  MAX_FIND_FILES_BATCH,
  NEGATIVE_TTL_MS,
  peekFileCandidates,
  POSITIVE_TTL_MS,
  resolveFileCandidates,
  sameFoundFile,
} from '../src/renderer/src/components/file-link-cache';

describe('file-link-cache', () => {
  beforeEach(() => {
    clearFileLinkCache();
  });

  it('serves cached hits synchronously on subsequent peeks without re-fetching', async () => {
    const batches: string[][] = [];

    const findFiles = async (paths: string[]) => {
      batches.push(paths);

      return paths.map(p =>
        p === 'src/a.ts' ? {folder: 'repo', relative: 'src/a.ts'} : null,
      );
    };

    assert.deepEqual(peekFileCandidates('local:w1:main', ['src/a.ts'], 1000), {
      found: null,
      fresh: false,
    });

    const first = await resolveFileCandidates(
      'local:w1:main',
      ['src/a.ts'],
      findFiles,
      () => 1000,
    );

    assert.deepEqual(first, {
      target: 'src/a.ts',
      folder: 'repo',
      relative: 'src/a.ts',
    });

    assert.deepEqual(batches, [['src/a.ts']]);

    // Switching threads in the same checkout gets an immediate fresh hit.
    assert.deepEqual(peekFileCandidates('local:w1:main', ['src/a.ts'], 2000), {
      found: first,
      fresh: true,
    });

    const second = await resolveFileCandidates(
      'local:w1:main',
      ['src/a.ts'],
      findFiles,
      () => 2000,
    );

    assert.deepEqual(second, first);
    assert.equal(batches.length, 1);
  });

  it('coalesces multiple uncached paths from the same tick into one batched call', async () => {
    const batches: string[][] = [];

    const findFiles = async (paths: string[]) => {
      batches.push(paths);

      return paths.map(p =>
        p === 'src/missing.ts' ? null : {folder: 'repo', relative: p},
      );
    };

    const [a, b, c, dup] = await Promise.all([
      resolveFileCandidates('local:w1:main', ['src/a.ts'], findFiles),
      resolveFileCandidates('local:w1:main', ['src/b.ts'], findFiles),
      resolveFileCandidates('local:w1:main', ['src/missing.ts'], findFiles),
      resolveFileCandidates('local:w1:main', ['src/a.ts'], findFiles),
    ]);

    assert.deepEqual(batches, [['src/a.ts', 'src/b.ts', 'src/missing.ts']]);
    assert.deepEqual(a, {
      target: 'src/a.ts',
      folder: 'repo',
      relative: 'src/a.ts',
    });

    assert.deepEqual(b, {
      target: 'src/b.ts',
      folder: 'repo',
      relative: 'src/b.ts',
    });

    assert.equal(c, null);
    assert.deepEqual(dup, a);
  });

  it('chunks batches larger than MAX_FIND_FILES_BATCH', async () => {
    const chunkSizes: number[] = [];

    const findFiles = async (paths: string[]) => {
      chunkSizes.push(paths.length);

      return paths.map(p => ({folder: 'repo', relative: p}));
    };

    const total = MAX_FIND_FILES_BATCH + 10;
    const results = await Promise.all(
      Array.from({length: total}, (_, i) =>
        resolveFileCandidates('local:w1:main', [`src/f${i}.ts`], findFiles),
      ),
    );

    assert.deepEqual(chunkSizes, [MAX_FIND_FILES_BATCH, 10]);
    assert.equal(results.length, total);
    assert.equal(results[total - 1]?.relative, `src/f${total - 1}.ts`);
  });

  it('isolates cached lookups across workspaces and worktrees', async () => {
    const batches: string[][] = [];

    const findFiles = async (paths: string[]) => {
      batches.push(paths);

      return paths.map(() => ({folder: 'repo', relative: 'src/only-here.ts'}));
    };

    await resolveFileCandidates(
      'local:w1:wt-a',
      ['src/only-here.ts'],
      findFiles,
      () => 1000,
    );

    assert.equal(
      peekFileCandidates('local:w1:wt-b', ['src/only-here.ts'], 1000).found,
      null,
    );

    assert.equal(
      peekFileCandidates('local:w1:wt-b', ['src/only-here.ts'], 1000).fresh,
      false,
    );

    assert.equal(batches.length, 1);
  });

  it('keeps showing stale positive hits while marking them for background revalidation', async () => {
    let now = 1000;
    let exists = true;
    let calls = 0;

    const findFiles = async (paths: string[]) => {
      calls++;

      return paths.map(p => (exists ? {folder: 'repo', relative: p} : null));
    };

    const hit = await resolveFileCandidates(
      'local:w1:main',
      ['src/app.ts'],
      findFiles,
      () => now,
    );

    assert.equal(calls, 1);

    // After TTL expires, peek still returns the cached hit (no flash) with fresh: false.
    now += POSITIVE_TTL_MS + 1;
    assert.deepEqual(peekFileCandidates('local:w1:main', ['src/app.ts'], now), {
      found: hit,
      fresh: false,
    });

    // Background revalidation picks up a deletion cleanly.
    exists = false;
    const refreshed = await resolveFileCandidates(
      'local:w1:main',
      ['src/app.ts'],
      findFiles,
      () => now,
    );

    assert.equal(refreshed, null);
    assert.equal(calls, 2);
  });

  it('re-checks negative misses after NEGATIVE_TTL_MS so newly created files link', async () => {
    let now = 1000;
    let exists = false;
    let calls = 0;

    const findFiles = async (paths: string[]) => {
      calls++;

      return paths.map(p => (exists ? {folder: 'repo', relative: p} : null));
    };

    assert.equal(
      await resolveFileCandidates(
        'local:w1:main',
        ['src/new.ts'],
        findFiles,
        () => now,
      ),
      null,
    );

    assert.equal(calls, 1);

    // Within TTL: cached miss stays fresh.
    assert.deepEqual(
      peekFileCandidates('local:w1:main', ['src/new.ts'], now + 1000),
      {found: null, fresh: true},
    );

    // After TTL: stale miss triggers a fresh lookup and finds the new file.
    now += NEGATIVE_TTL_MS + 1;
    exists = true;
    assert.equal(
      peekFileCandidates('local:w1:main', ['src/new.ts'], now).fresh,
      false,
    );

    const found = await resolveFileCandidates(
      'local:w1:main',
      ['src/new.ts'],
      findFiles,
      () => now,
    );

    assert.deepEqual(found, {
      target: 'src/new.ts',
      folder: 'repo',
      relative: 'src/new.ts',
    });

    assert.equal(calls, 2);
  });

  it('handles fallback candidate lists in order', async () => {
    const batches: string[][] = [];

    const findFiles = async (paths: string[]) => {
      batches.push(paths);

      return paths.map(p =>
        p === 'docs/guide.md'
          ? {folder: 'repo', relative: 'docs/guide.md'}
          : null,
      );
    };

    const hit = await resolveFileCandidates(
      'local:w1:main',
      ['nested/guide.md', 'docs/guide.md'],
      findFiles,
      () => 1000,
    );

    assert.deepEqual(hit, {
      target: 'docs/guide.md',
      folder: 'repo',
      relative: 'docs/guide.md',
    });

    assert.deepEqual(batches, [['nested/guide.md'], ['docs/guide.md']]);

    assert.deepEqual(
      peekFileCandidates(
        'local:w1:main',
        ['nested/guide.md', 'docs/guide.md'],
        2000,
      ),
      {found: hit, fresh: true},
    );
  });

  it('resolves to null without throwing when the batch lookup fails', async () => {
    const findFiles = async () => {
      throw new Error('host unavailable');
    };

    const result = await resolveFileCandidates(
      'local:w1:main',
      ['src/a.ts'],
      findFiles,
    );

    assert.equal(result, null);
  });

  it('compares FoundFile values accurately', () => {
    const a = {target: 'a.ts', folder: 'repo', relative: 'a.ts'};
    assert.equal(sameFoundFile(null, null), true);
    assert.equal(sameFoundFile(a, null), false);
    assert.equal(sameFoundFile(a, {...a}), true);
    assert.equal(sameFoundFile(a, {...a, dir: true}), false);
  });
});
