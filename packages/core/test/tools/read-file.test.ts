import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import {LocalSandbox} from '@n8n-werk/sandbox';

import {builtinTools} from '../../src/control/capabilities/tools/registry.ts';
import {INLINE_CHARS} from '../../src/execution/tool-output.ts';

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function workspace(files: Record<string, string | Uint8Array>) {
  const dir = mkdtempSync(path.join(tmpdir(), 'loop-ws-'));
  for (const [name, data] of Object.entries(files))
    writeFileSync(path.join(dir, name), data);

  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const read = (input: {path: string; offset?: number; limit?: number}) =>
    builtinTools.read_file!.run(input, {
      sandbox,
      signal: AbortSignal.timeout(10_000),
      onOutput: () => {},
    });

  return {read};
}

test('an image comes back as the image, not its bytes as text', async () => {
  const png = new Uint8Array(
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    ),
  );

  const {read} = workspace({'shot.png': png});
  const result = await read({path: 'shot.png'});

  assert.ok(result.ok);
  assert.equal(result.output, `shot.png (image/png, ${png.byteLength} B)`);
  assert.equal(result.images?.length, 1);
  assert.equal(result.images[0]!.mediaType, 'image/png');
  assert.deepEqual([...result.images[0]!.data], [...png]);
});

test('an image too big for the model is refused with a way to shrink it', async () => {
  const big = new Uint8Array(4_000_000);
  big.set(PNG_HEADER);
  const {read} = workspace({'huge.png': big});
  const result = await read({path: 'huge.png'});

  assert.equal(result.ok, false);
  assert.match(result.output, /too big to look at/);
  assert.equal(result.images, undefined);
});

test('other binary files are refused with their size', async () => {
  const {read} = workspace({'data.bin': new Uint8Array([1, 2, 0, 3, 4])});
  const result = await read({path: 'data.bin'});

  assert.equal(result.ok, false);
  assert.match(result.output, /binary file \(5 B\)/);
  assert.ok(result.output.length < 300);
});

test('a read stops within the inline limit, at a whole line, and says where to go on', async () => {
  // 2000 lines of 1990 characters: about 4M characters if the line limit alone applied.
  const line = 'x'.repeat(1990);
  const {read} = workspace({
    'wide.txt': Array.from({length: 2000}, () => line).join('\n'),
  });

  const result = await read({path: 'wide.txt'});
  assert.ok(result.ok);
  assert.ok(result.output.length <= INLINE_CHARS + 200);
  const next = /continue with offset=(\d+)/.exec(result.output)?.[1];
  assert.ok(next);
  assert.match(
    result.output,
    new RegExp(`(?:^|\\n)${Number(next) - 1}\\|x+\\n\\n\\[`),
  );

  const rest = await read({path: 'wide.txt', offset: Number(next)});
  assert.match(rest.output, new RegExp(`^${next}\\|x`));
});

test('limit still pages by lines', async () => {
  const {read} = workspace({'one.txt': 'a\nb'});
  const result = await read({path: 'one.txt', limit: 1});

  assert.match(
    result.output,
    /^1\|a\n\n\[1 more lines; continue with offset=2\]$/,
  );
});

test('text files read with compact line numbers', async () => {
  const {read} = workspace({'a.txt': 'hello\nworld'});

  assert.equal((await read({path: 'a.txt'})).output, '1|hello\n2|world');
});
