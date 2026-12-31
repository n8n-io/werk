import assert from 'node:assert/strict';
import {test} from 'node:test';
import {deflateSync} from 'node:zlib';

import {APICallError} from 'ai';

import {imageDecodeError} from '../../src/control/loop/errors.ts';
import {
  fitImages,
  toolImageOutput,
  userContent,
} from '../../src/intelligence/attachments.ts';
import {validateImage} from '../../src/shared/image-validation.ts';

// Minimal valid 1x1 PNG
const VALID_PNG = new Uint8Array(
  Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  ),
);

// Minimal valid 1x1 GIF89a
const VALID_GIF = new Uint8Array(
  Buffer.from(
    'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7',
    'base64',
  ),
);

// Minimal valid 1x1 WebP (VP8L lossless)
const VALID_WEBP = new Uint8Array(
  Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAfQ//73v/+BiOh/AAA=', 'base64'),
);

// Minimal valid 1x1 JPEG (SOI + SOF0 + SOS + EOI)
const VALID_JPEG = new Uint8Array([
  0xff,
  0xd8, // SOI
  0xff,
  0xc0,
  0x00,
  0x0b,
  0x08,
  0x00,
  0x01,
  0x00,
  0x01,
  0x01,
  0x01,
  0x11,
  0x00, // SOF0 1x1
  0xff,
  0xda,
  0x00,
  0x08,
  0x01,
  0x01,
  0x00,
  0x00,
  0x3f,
  0x00, // SOS
  0x7f, // dummy entropy byte
  0xff,
  0xd9, // EOI
]);

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  // Compute IEEE CRC32 over type + data
  let crc = 0xffffffff;

  for (let i = 4; i < 8 + data.length; i++) {
    crc ^= out[i]!;

    for (let k = 0; k < 8; k++) {
      crc = (crc & 1) !== 0 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }

  view.setUint32(8 + data.length, (crc ^ 0xffffffff) >>> 0, false);

  return out;
}

const PNG_SIG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

test('validateImage accepts valid PNG, JPEG, GIF, and WebP', () => {
  for (const [bytes, expectedType] of [
    [VALID_PNG, 'image/png'],
    [VALID_JPEG, 'image/jpeg'],
    [VALID_GIF, 'image/gif'],
    [VALID_WEBP, 'image/webp'],
  ] as const) {
    const res = validateImage(bytes);
    assert.equal(res.ok, true, `expected ${expectedType} to be valid`);

    if (res.ok) {
      assert.equal(res.mediaType, expectedType);
      assert.equal(res.width, 1);
      assert.equal(res.height, 1);
    }
  }
});

test('validateImage rejects PNG with wrong IHDR chunk length', () => {
  const badIhdr = pngChunk('IHDR', new Uint8Array(12)); // expected 13
  const idat = pngChunk('IDAT', deflateSync(new Uint8Array([0, 0, 0, 0, 0])));
  const iend = pngChunk('IEND', new Uint8Array(0));
  const bytes = Buffer.concat([PNG_SIG, badIhdr, idat, iend]);

  const res = validateImage(bytes, 'image/png');
  assert.equal(res.ok, false);
  if (!res.ok) assert.match(res.reason, /IHDR.*length/i);
});

test('validateImage rejects PNG with corrupt CRC or corrupt IDAT zlib stream', () => {
  // Corrupt IHDR CRC
  const badCrc = new Uint8Array(VALID_PNG);
  badCrc[29] = badCrc[29]! ^ 0xff;
  const crcRes = validateImage(badCrc);
  assert.equal(crcRes.ok, false);
  if (!crcRes.ok) assert.match(crcRes.reason, /CRC/i);

  // Corrupt IDAT zlib payload (valid CRC, garbage deflate)
  const ihdrData = VALID_PNG.subarray(16, 29);
  const ihdr = pngChunk('IHDR', ihdrData);
  const badIdat = pngChunk(
    'IDAT',
    new Uint8Array([0x78, 0x9c, 0xff, 0xff, 0xff]),
  );

  const iend = pngChunk('IEND', new Uint8Array(0));
  const badZlib = Buffer.concat([PNG_SIG, ihdr, badIdat, iend]);

  const zlibRes = validateImage(badZlib);
  assert.equal(zlibRes.ok, false);
  if (!zlibRes.ok) assert.match(zlibRes.reason, /zlib|corrupt/i);
});

test('validateImage rejects truncated JPEG, GIF, WebP, and mislabeled non-images', () => {
  // Truncated JPEG (missing EOI)
  assert.equal(
    validateImage(VALID_JPEG.subarray(0, VALID_JPEG.length - 2)).ok,
    false,
  );

  // Truncated GIF (missing trailer)
  assert.equal(
    validateImage(VALID_GIF.subarray(0, VALID_GIF.length - 1)).ok,
    false,
  );

  // Truncated WebP
  assert.equal(validateImage(VALID_WEBP.subarray(0, 16)).ok, false);
  // HTML claiming to be PNG
  const html = new TextEncoder().encode('<html>not a png</html>');
  const htmlRes = validateImage(html, 'image/png');
  assert.equal(htmlRes.ok, false);
});

test('fitImages self-heals already-stored corrupt attachments by swapping them for text notes', async () => {
  const corruptPng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 5,
  ]);

  const stored: Record<string, Uint8Array> = {
    'bad-user.png': corruptPng,
    'bad-tool.png': corruptPng,
    'good.png': VALID_PNG,
  };

  const messages = [
    {
      role: 'user' as const,
      content: await userContent(
        'check these',
        [
          {
            id: 'bad-user.png',
            name: 'bad.png',
            mediaType: 'image/png',
            size: corruptPng.length,
          },
          {
            id: 'good.png',
            name: 'good.png',
            mediaType: 'image/png',
            size: VALID_PNG.length,
          },
        ],
        async id => stored[id]!,
        {image: true, pdf: true},
      ),
    },
    {
      role: 'tool' as const,
      content: [
        {
          type: 'tool-result' as const,
          toolCallId: 'c1',
          toolName: 'read_file',
          output: toolImageOutput('shot', [
            {id: 'bad-tool.png', mediaType: 'image/png'},
          ]),
        },
      ],
    },
  ];

  const fitted = await fitImages(messages, async id => stored[id]!, {
    images: 10,
    bytes: 10_000_000,
  });

  // User message: bad.png became a text note, good.png remained a file part
  const userParts = fitted.messages[0]!.content as Array<{
    type: string;
    text?: string;
  }>;

  assert.ok(
    userParts.some(p => p.type === 'text' && p.text?.includes('was left out')),
  );

  assert.ok(userParts.some(p => p.type === 'file'));

  // Tool message: bad-tool.png became a text note
  const toolPart = (
    fitted.messages[1]!.content as Array<{
      output: {value: Array<{type: string; text?: string}>};
    }>
  )[0]!;

  assert.ok(
    toolPart.output.value.some(
      p => p.type === 'text' && p.text?.includes('was left out'),
    ),
  );
});

test('imageDecodeError detects provider 400 image decode failures and ignores 500s', () => {
  const err400 = new APICallError({
    message:
      'image_decode_failed: Image decode: Format error decoding Png: Chunk length wrong: IHDR',
    url: 'https://api.example.com/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 400,
    responseBody: JSON.stringify({error: {code: 'image_decode_failed'}}),
  });

  assert.equal(imageDecodeError(err400), true);

  const err500 = new APICallError({
    message: 'image_decode_failed',
    url: 'https://api.example.com/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 500,
  });

  assert.equal(imageDecodeError(err500), false);
});
