import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {realish} from '../src/canvas/preview-files';
import {assertInsideFoldersRoot, insideFoldersRoot} from '../src/folders-root';

test('realish preserves top-level non-existent path names', () => {
  if (process.platform === 'win32') return;
  assert.equal(
    realish('/n8n_werk_nonexistent_top_level_xyz'),
    '/n8n_werk_nonexistent_top_level_xyz',
  );
});

test('insideFoldersRoot blocks escapes, prefix collisions, dangling symlinks, and symlink loops', () => {
  const dir = mkdtempSync(join(tmpdir(), 'n8n-werk-folders-root-'));

  try {
    const root = join(dir, 'workspaces');
    const sibling = join(dir, 'workspaces-evil');
    const outside = join(dir, 'outside');
    mkdirSync(join(root, 'notes'), {recursive: true});
    mkdirSync(sibling, {recursive: true});
    mkdirSync(outside, {recursive: true});

    // Basic containment and non-existent children inside root.
    assert.equal(insideFoldersRoot(root, root), true);
    assert.equal(insideFoldersRoot(root, join(root, 'notes')), true);
    assert.equal(insideFoldersRoot(root, join(root, 'fresh', 'deep')), true);

    // Traversal and sibling prefix collision.
    assert.equal(insideFoldersRoot(root, outside), false);
    assert.equal(insideFoldersRoot(root, sibling), false);
    assert.equal(insideFoldersRoot(root, join(root, '..', 'outside')), false);

    // Existing symlink pointing outside vs inside.
    symlinkSync(outside, join(root, 'link-out'));
    symlinkSync(join(root, 'notes'), join(root, 'link-in'));
    assert.equal(insideFoldersRoot(root, join(root, 'link-out')), false);
    assert.equal(insideFoldersRoot(root, join(root, 'link-out', 'sub')), false);
    assert.equal(insideFoldersRoot(root, join(root, 'link-in')), true);

    // Dangling symlink pointing outside, and chained dangling symlinks.
    symlinkSync(join(outside, 'not-yet'), join(root, 'dangling-out'));
    symlinkSync(join(root, 'dangling-out'), join(root, 'chained-out'));
    assert.equal(insideFoldersRoot(root, join(root, 'dangling-out')), false);
    assert.equal(
      insideFoldersRoot(root, join(root, 'dangling-out', 'sub')),
      false,
    );

    assert.equal(insideFoldersRoot(root, join(root, 'chained-out')), false);

    // Dangling symlink pointing inside root stays allowed.
    symlinkSync(join(root, 'future-dir'), join(root, 'dangling-in'));
    assert.equal(insideFoldersRoot(root, join(root, 'dangling-in')), true);

    // Symlink loop (and paths under a loop or regular file) do not hang or throw.
    symlinkSync(join(root, 'loop-b'), join(root, 'loop-a'));
    symlinkSync(join(root, 'loop-a'), join(root, 'loop-b'));
    assert.doesNotThrow(() => insideFoldersRoot(root, join(root, 'loop-a')));
    assert.doesNotThrow(() =>
      insideFoldersRoot(root, join(root, 'loop-a', 'child')),
    );

    // Relative dangling symlink inside a symlinked directory resolves relative to the symlinked dir's real path.
    mkdirSync(join(outside, 'a', 'b'), {recursive: true});
    symlinkSync(join(outside, 'a', 'b'), join(root, 'dir-out'));
    symlinkSync('../c', join(outside, 'a', 'b', 'rel-dangling'));
    assert.equal(
      insideFoldersRoot(root, join(root, 'dir-out', 'rel-dangling')),
      false,
    );

    // Folder names starting with ".." inside root are still inside root.
    assert.equal(insideFoldersRoot(root, join(root, '..notes')), true);

    // Case-insensitive volumes (macOS default APFS / Windows): differently-cased existing ancestor still matches.
    const upperRoot = join(dir, 'WORKSPACES');
    let caseInsensitive = false;

    try {
      caseInsensitive =
        realpathSync.native(upperRoot) === realpathSync.native(root);
    } catch {
      caseInsensitive = false;
    }

    if (caseInsensitive) {
      assert.equal(insideFoldersRoot(root, join(upperRoot, 'notes')), true);
      assert.equal(insideFoldersRoot(root, join(upperRoot, 'fresh')), true);
    }

    assert.throws(
      () => assertInsideFoldersRoot(root, outside),
      /must be inside/,
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
