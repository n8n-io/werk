import assert from 'node:assert/strict';
import {mkdtempSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import sharp from 'sharp';

import {sharpImages} from '../src/node/index.ts';

const FIT = {edge: 1568, maxBytes: 3_750_000};

/** A solid PNG: light at any size. */
const solid = (width: number, height: number) =>
  sharp({
    create: {width, height, channels: 3, background: {r: 40, g: 120, b: 200}},
  })
    .png()
    .toBuffer();

/** A PNG of noise: heavy, as a photo saved as PNG is. */
const noise = (width: number, height: number) => {
  const raw = Buffer.alloc(width * height * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 2654435761) >>> 24;

  return sharp(raw, {raw: {width, height, channels: 3}})
    .png({compressionLevel: 0})
    .toBuffer();
};

const sizeOf = async (bytes: Buffer) => {
  const {width, height, format} = await sharp(bytes).metadata();

  return {width, height, format};
};

test('an image within the edge and light enough is kept as it is', async () => {
  const bytes = await solid(800, 600);
  const out = await sharpImages.downscale(bytes, 'image/png', FIT);

  assert.equal(out.bytes, bytes);
  assert.equal(out.mediaType, 'image/png');
});

test('a larger image is fitted to the edge on its longest side, in its own format when light enough', async () => {
  const wide = await sharpImages.downscale(
    await solid(4000, 2000),
    'image/png',
    FIT,
  );

  assert.equal(wide.mediaType, 'image/png');
  assert.deepEqual(await sizeOf(wide.bytes), {
    width: 1568,
    height: 784,
    format: 'png',
  });

  const tall = await sharpImages.downscale(
    await sharp(await solid(1000, 3136))
      .jpeg()
      .toBuffer(),
    'image/jpeg',
    FIT,
  );

  assert.equal(tall.mediaType, 'image/jpeg');
  assert.deepEqual(await sizeOf(tall.bytes), {
    width: 500,
    height: 1568,
    format: 'jpeg',
  });
});

test('a PNG too heavy in its own format becomes a JPEG, a step smaller if it must, never below 3/4 of the edge', async () => {
  const bytes = await noise(2000, 1500);
  const maxBytes = 1_200_000;
  const out = await sharpImages.downscale(bytes, 'image/png', {
    edge: 1568,
    maxBytes,
  });

  assert.equal(out.mediaType, 'image/jpeg');
  assert.ok(out.bytes.length <= maxBytes, `${out.bytes.length} bytes`);
  const {width, format} = await sizeOf(out.bytes);
  assert.equal(format, 'jpeg');
  assert.ok(width && width <= 1568 && width >= 1176, `width ${width}`);

  // Nothing fits: the lightest try, still readable, over the limit.
  const over = await sharpImages.downscale(bytes, 'image/png', {
    edge: 1568,
    maxBytes: 1_000,
  });

  assert.equal(over.mediaType, 'image/jpeg');
  assert.equal((await sizeOf(over.bytes)).width, 1176);
});

test('bytes that are not an image fail instead of passing through corrupt data', async () => {
  const bytes = Buffer.from('not an image');
  await assert.rejects(
    () => sharpImages.downscale(bytes, 'image/png', FIT),
    /Could not decode image\/png image/,
  );
});

test('dataUrl gives a PNG data URL fitted to the edge, or null for what is not an image', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'loop-images-'));
  const file = join(dir, 'pasted');
  writeFileSync(
    file,
    await sharp(await solid(1200, 600))
      .jpeg()
      .toBuffer(),
  );

  const url = await sharpImages.dataUrl(file, 300);
  assert.ok(url);
  assert.ok(url.startsWith('data:image/png;base64,'), url);
  const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  assert.deepEqual(await sizeOf(png), {width: 300, height: 150, format: 'png'});

  writeFileSync(join(dir, 'notes.txt'), 'hello');
  assert.equal(await sharpImages.dataUrl(join(dir, 'notes.txt')), null);
  assert.equal(await sharpImages.dataUrl(join(dir, 'missing.png')), null);
});
