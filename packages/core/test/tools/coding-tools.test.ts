import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '@n8n-loop/sandbox';

import {editFile} from '../../src/control/capabilities/tools/edit-file.ts';
import {listFiles} from '../../src/control/capabilities/tools/list-files.ts';
import {
  applyEdits,
  multiEdit,
} from '../../src/control/capabilities/tools/multi-edit.ts';
import {
  reviewSearch,
  search,
} from '../../src/control/capabilities/tools/search.ts';
import {REVIEW_PROFILE} from '../../src/control/review-profile.ts';

function ctx(sandbox: LocalSandbox, callId = 'test-call') {
  return {
    sandbox,
    policy: 'yolo' as const,
    signal: new AbortController().signal,
    onOutput: () => {},
    callId,
  };
}

test('search supports literal (-F), files_only (-l), context (-C), max_results, and --max-columns-preview', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rokura-search-'));
  writeFileSync(
    path.join(dir, 'a.ts'),
    [
      'line 1 before',
      'const x = foo(bar)[0];',
      'line 3 after',
      'line 4 gap',
      'const y = foo(bar)[0];',
      'line 6 after',
    ].join('\n') + '\n',
  );

  writeFileSync(
    path.join(dir, 'b.ts'),
    'const z = foo(bar)[0];\nconst w = foo(bar)[0];\n',
  );

  writeFileSync(
    path.join(dir, 'minified.js'),
    `${'a'.repeat(400)}NEEDLE_TOKEN${'b'.repeat(400)}\n`,
  );

  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});

  // literal (-F) matches regex metacharacters without escaping
  const lit = await search.run(
    {pattern: 'foo(bar)[0]', literal: true},
    ctx(sandbox),
  );

  assert.equal(lit.ok, true);
  assert.ok(lit.output.includes('a.ts:2:const x = foo(bar)[0];'));
  assert.ok(lit.output.includes('b.ts:1:const z = foo(bar)[0];'));

  // files_only (-l) returns file paths only
  const filesOnly = await search.run(
    {pattern: 'foo(bar)[0]', literal: true, files_only: true},
    ctx(sandbox),
  );

  assert.equal(filesOnly.ok, true);
  const fileLines = filesOnly.output.split('\n').sort();
  assert.deepEqual(fileLines, ['./a.ts', './b.ts']);

  // files_only + max_results caps total files with truncation note
  const filesCapped = await search.run(
    {pattern: 'foo(bar)[0]', literal: true, files_only: true, max_results: 1},
    ctx(sandbox),
  );

  assert.equal(filesCapped.ok, true);
  assert.match(filesCapped.output, /\[Truncated at 1 files/);

  // context (-C 1) includes surrounding lines
  const withCtx = await search.run(
    {pattern: 'foo(bar)[0]', literal: true, path: 'a.ts', context: 1},
    ctx(sandbox),
  );

  assert.equal(withCtx.ok, true);
  assert.ok(withCtx.output.includes('a.ts-1-line 1 before'));
  assert.ok(withCtx.output.includes('a.ts:2:const x = foo(bar)[0];'));
  assert.ok(withCtx.output.includes('a.ts-3-line 3 after'));

  // max_results caps total matches across files
  const capped = await search.run(
    {pattern: 'foo(bar)[0]', literal: true, max_results: 2},
    ctx(sandbox),
  );

  assert.equal(capped.ok, true);
  assert.match(capped.output, /\[Truncated at 2 matches/);

  // --max-columns-preview shows a preview of long minified lines instead of omitting them
  const longLine = await search.run(
    {pattern: 'NEEDLE_TOKEN', path: 'minified.js'},
    ctx(sandbox),
  );

  assert.equal(longLine.ok, true);
  assert.ok(longLine.output.includes('minified.js:1:'));
  assert.ok(longLine.output.includes('omitted'));
});

test('review clamps integer context and honors an exact match limit', async t => {
  const input = {pattern: 'hit', context: 30};
  assert.ok(!search.spec.parse(input).ok);
  for (const context of [-1, 1.5, 25.5])
    assert.ok(!reviewSearch.spec.parse({...input, context}).ok);

  const root = mkdtempSync(path.join(tmpdir(), 'rokura-search-'));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  writeFileSync(
    path.join(root, 'sample'),
    'hit\n'.repeat(31) + 'after:42: detail\n'.repeat(21),
  );

  const context = {
    ...ctx(new LocalSandbox({root, isolation: 'none'})),
    reviewProfile: REVIEW_PROFILE,
  };

  const result = await reviewSearch.run({...input, max_results: 31}, context);
  assert.match(result.output, /sample:31:hit/);
  assert.match(result.output, /sample-51-after:42: detail$/);
  assert.doesNotMatch(result.output, /Truncated/);
});

test('edit_file and multi_edit report 1-based line numbers on multi-match and nearest-line hints on mismatch', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rokura-edit-diag-'));
  const filePath = path.join(dir, 'sample.ts');
  writeFileSync(
    filePath,
    [
      'export function alpha() {',
      '  const value = computeTotal(items);',
      '  return value;',
      '}',
      '',
      'export function beta() {',
      '  return value;',
      '}',
    ].join('\n') + '\n',
  );

  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});

  // edit_file multi-match includes 1-based line numbers
  const multi = await editFile.run(
    {
      path: 'sample.ts',
      old_string: '  return value;',
      new_string: '  return value + 1;',
    },
    ctx(sandbox),
  );

  assert.equal(multi.ok, false);
  assert.match(multi.output, /matches 2 times in sample\.ts \(at lines 3, 7\)/);

  // edit_file mismatch includes nearest-line hint
  const miss = await editFile.run(
    {
      path: 'sample.ts',
      old_string: '  const value = computeTotals(items);',
      new_string: '  const value = 0;',
    },
    ctx(sandbox),
  );

  assert.equal(miss.ok, false);
  assert.match(
    miss.output,
    /old_string not found in sample\.ts\. Nearest match at line 2:.*computeTotal\(items\)/,
  );

  // multi_edit preserves existing prefix and appends line numbers / nearest-line hints
  const appliedMulti = applyEdits('foo\nbar\nfoo\n', [
    {old_string: 'foo', new_string: 'baz'},
  ]);

  assert.equal(appliedMulti.ok, false);
  assert.match(
    appliedMulti.error,
    /Edit 1 of 1: old_string matches 2 times \(at lines 1, 3\)/,
  );

  const multiMiss = await multiEdit.run(
    {
      path: 'sample.ts',
      edits: [
        {
          old_string: '  const value = computeTotals(items);',
          new_string: '  const value = 0;',
        },
      ],
    },
    ctx(sandbox),
  );

  assert.equal(multiMiss.ok, false);
  assert.match(
    multiMiss.output,
    /Edit 1 of 1: old_string not found\. Nearest match at line 2:.*computeTotal\(items\)/,
  );
});

test('list_files supports offset/limit pagination, continuation hints, and sorted walk fallback', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'rokura-list-'));
  mkdirSync(path.join(dir, 'sub'));

  for (let i = 1; i <= 12; i++) {
    const name = `file-${String(i).padStart(2, '0')}.txt`;
    writeFileSync(path.join(dir, name), `${i}\n`);
  }

  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});

  // Page 1
  const page1 = await listFiles.run({limit: 5}, ctx(sandbox));
  assert.equal(page1.ok, true);
  assert.ok(page1.output.includes('file-01.txt'));
  assert.ok(page1.output.includes('file-05.txt'));
  assert.ok(!page1.output.includes('file-06.txt'));
  assert.match(
    page1.output,
    /\[Showing 1-5 of 12 files \(7 more\)\. Pass offset=5 to continue/,
  );

  // Page 2
  const page2 = await listFiles.run({offset: 5, limit: 5}, ctx(sandbox));
  assert.equal(page2.ok, true);
  assert.ok(page2.output.includes('file-06.txt'));
  assert.ok(page2.output.includes('file-10.txt'));
  assert.match(
    page2.output,
    /\[Showing 6-10 of 12 files \(2 more\)\. Pass offset=10 to continue/,
  );

  // Final page
  const page3 = await listFiles.run({offset: 10, limit: 5}, ctx(sandbox));
  assert.equal(page3.ok, true);
  assert.ok(page3.output.includes('file-11.txt'));
  assert.ok(page3.output.includes('file-12.txt'));
  assert.match(page3.output, /\[Showing 11-12 of 12 files\.\]/);

  // Out-of-range offset
  const empty = await listFiles.run({offset: 50, limit: 5}, ctx(sandbox));
  assert.equal(empty.ok, true);
  assert.match(empty.output, /no files at offset 50; 12 total files/);

  // Non-rg fallback (ENOENT) still sorts all files before slicing offset/limit
  const noRgSandbox: LocalSandbox = Object.create(sandbox, {
    run: {
      value: async () => {
        const err = new Error('rg missing') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      },
    },
  });

  const fallbackPage = await listFiles.run(
    {offset: 2, limit: 3},
    ctx(noRgSandbox),
  );

  assert.equal(fallbackPage.ok, true);
  const lines = fallbackPage.output.split('\n').slice(0, 3);
  assert.deepEqual(lines, ['file-03.txt', 'file-04.txt', 'file-05.txt']);
});
