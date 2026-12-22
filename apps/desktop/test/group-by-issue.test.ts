import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  groupWorktreesByIssue,
  stripCommonPrefix,
} from '../src/renderer/src/features/issues/group-by-issue';

const w = (id: string, issue: string | null = null) => ({id, issue});
const shape = (
  items: ReturnType<
    typeof groupWorktreesByIssue<{id: string; issue: string | null}>
  >,
) =>
  items.map(i =>
    i.kind === 'worktree'
      ? i.worktree.id
      : `${i.issueId}[${i.worktrees.map(x => x.id).join(',')}]`,
  );

describe('groupWorktreesByIssue', () => {
  it('keeps worktrees without an issue, or alone on theirs, as they are', () => {
    const items = groupWorktreesByIssue(
      [w('a'), w('b', 'ENG-1'), w('c', 'ENG-2')],
      x => x.issue,
    );

    assert.deepEqual(shape(items), ['a', 'b', 'c']);
    assert.deepEqual(
      items.map(i => i.key),
      ['a', 'b', 'c'],
    );
  });

  it('draws worktrees sharing an issue as one item where the first of them was', () => {
    const items = groupWorktreesByIssue(
      [
        w('a'),
        w('b', 'ENG-1'),
        w('c', 'ENG-2'),
        w('d', 'ENG-1'),
        w('e'),
        w('f', 'ENG-1'),
      ],
      x => x.issue,
    );

    assert.deepEqual(shape(items), ['a', 'ENG-1[b,d,f]', 'c', 'e']);
    assert.equal(items[1]?.key, 'issue:ENG-1');
  });

  it('groups each shared issue apart', () => {
    const items = groupWorktreesByIssue(
      [w('a', 'X-1'), w('b', 'X-2'), w('c', 'X-2'), w('d', 'X-1')],
      x => x.issue,
    );

    assert.deepEqual(shape(items), ['X-1[a,d]', 'X-2[b,c]']);
  });

  it('is empty for no worktrees', () => {
    assert.deepEqual(
      groupWorktreesByIssue([], () => null),
      [],
    );
  });
});

describe('stripCommonPrefix', () => {
  it('drops the shared start up to its last separator', () => {
    assert.deepEqual(
      stripCommonPrefix([
        'flo/cet-1296-tool-node-step',
        'flo/cet-1296-tool-node-fix',
      ]),
      ['step', 'fix'],
    );
  });

  it("doesn't split a word the names share part of", () => {
    assert.deepEqual(stripCommonPrefix(['flo/fix-alpha', 'flo/fix-also']), [
      'alpha',
      'also',
    ]);

    assert.deepEqual(stripCommonPrefix(['feat_ab', 'feat_ac']), ['ab', 'ac']);
    assert.deepEqual(stripCommonPrefix(['a.b.c', 'a.b.d', 'a.x']), [
      'b.c',
      'b.d',
      'x',
    ]);
  });

  it('cuts back further when a name would be left empty', () => {
    assert.deepEqual(stripCommonPrefix(['flo/cet-1-a', 'flo/cet-1-a-b']), [
      'a',
      'a-b',
    ]);

    assert.deepEqual(stripCommonPrefix(['flo/x/', 'flo/x/y']), ['x/', 'x/y']);
    assert.deepEqual(stripCommonPrefix(['a/b', 'a/b']), ['b', 'b']);
  });

  it('keeps names whole without a shared start ending at a separator', () => {
    assert.deepEqual(stripCommonPrefix(['main', 'mainline']), [
      'main',
      'mainline',
    ]);

    assert.deepEqual(stripCommonPrefix(['abc', 'xyz']), ['abc', 'xyz']);
    assert.deepEqual(stripCommonPrefix(['flo', 'flo-x']), ['flo', 'flo-x']);
  });

  it('keeps fewer than two names whole', () => {
    assert.deepEqual(stripCommonPrefix([]), []);
    assert.deepEqual(stripCommonPrefix(['flo/cet-1-a']), ['flo/cet-1-a']);
  });
});
