import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {afterEach, test} from 'node:test';

import {
  MOD_ICON_MAX_BYTES,
  resolveModIcon,
  resolveModIconFromFiles,
  resolveModRailNavIcons,
} from '../src/mods/mod-icon.ts';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
  'base64',
);

const WEBP_HEADER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56,
  0x50, 0x38, 0x20,
]);

const MONO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="currentColor"><circle cx="12" cy="12" r="9"/></svg>';

const COLOR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="#635BFF"/></svg>';

const dirs: string[] = [];

function makeModDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'werk-mod-icon-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'assets'), {recursive: true});

  return dir;
}

afterEach(() => {
  for (const d of dirs.splice(0)) {
    rmSync(d, {recursive: true, force: true});
  }
});

test('passes Lucide icon names through untouched', () => {
  const dir = makeModDir();
  assert.equal(resolveModIcon(dir, 'shopping-bag'), 'shopping-bag');
  assert.equal(resolveModIcon(dir, '  Code2  '), 'Code2');
  assert.equal(resolveModIcon(dir, ''), undefined);
  assert.equal(resolveModIcon(dir, undefined), undefined);
});

test('inlines monochrome currentColor SVGs with mono: prefix', () => {
  const dir = makeModDir();
  writeFileSync(join(dir, 'assets/logo.svg'), MONO_SVG);

  const out = resolveModIcon(dir, 'assets/logo.svg');
  assert.match(out ?? '', /^mono:data:image\/svg\+xml;base64,/);

  const outDotSlash = resolveModIcon(dir, './assets/logo.svg');
  assert.equal(outDotSlash, out);
});

test('inlines full-color SVGs without mono: prefix and honors #mono / #color overrides', () => {
  const dir = makeModDir();
  writeFileSync(join(dir, 'assets/brand.svg'), COLOR_SVG);
  writeFileSync(join(dir, 'assets/mono.svg'), MONO_SVG);

  assert.match(
    resolveModIcon(dir, 'assets/brand.svg') ?? '',
    /^data:image\/svg\+xml;base64,/,
  );

  assert.match(
    resolveModIcon(dir, 'assets/brand.svg#mono') ?? '',
    /^mono:data:image\/svg\+xml;base64,/,
  );

  assert.match(
    resolveModIcon(dir, 'assets/mono.svg#color') ?? '',
    /^data:image\/svg\+xml;base64,/,
  );

  assert.equal(resolveModIcon(dir, 'assets/brand.svg#bogus'), undefined);
});

test('validates PNG and WebP magic bytes', () => {
  const dir = makeModDir();
  writeFileSync(join(dir, 'assets/ok.png'), PNG_1X1);
  writeFileSync(join(dir, 'assets/ok.webp'), WEBP_HEADER);
  writeFileSync(join(dir, 'assets/fake.png'), 'not a png at all');
  writeFileSync(join(dir, 'assets/fake.svg'), '<html><body>nope</body></html>');

  assert.match(
    resolveModIcon(dir, 'assets/ok.png') ?? '',
    /^data:image\/png;base64,/,
  );

  assert.match(
    resolveModIcon(dir, 'assets/ok.webp') ?? '',
    /^data:image\/webp;base64,/,
  );

  assert.equal(resolveModIcon(dir, 'assets/fake.png'), undefined);
  assert.equal(resolveModIcon(dir, 'assets/fake.svg'), undefined);
});

test('rejects schemes, path traversal, symlinks outside folder, and oversized files', () => {
  const dir = makeModDir();
  const outside = makeModDir();
  writeFileSync(join(outside, 'secret.svg'), MONO_SVG);
  symlinkSync(join(outside, 'secret.svg'), join(dir, 'assets/escape.svg'));
  writeFileSync(
    join(dir, 'assets/huge.svg'),
    `<svg>${'a'.repeat(MOD_ICON_MAX_BYTES + 10)}</svg>`,
  );

  assert.equal(
    resolveModIcon(dir, 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='),
    undefined,
  );

  assert.equal(resolveModIcon(dir, 'https://example.com/icon.svg'), undefined);
  assert.equal(
    resolveModIcon(dir, 'mono:data:image/svg+xml;base64,abc'),
    undefined,
  );

  assert.equal(resolveModIcon(dir, '../outside.svg'), undefined);
  assert.equal(resolveModIcon(dir, '/etc/passwd.svg'), undefined);
  assert.equal(resolveModIcon(dir, 'assets/escape.svg'), undefined);
  assert.equal(resolveModIcon(dir, 'assets/huge.svg'), undefined);
  assert.equal(resolveModIcon(dir, 'assets/missing.svg'), undefined);
});

test('invalidates cache when icon file changes on disk', () => {
  const dir = makeModDir();
  const file = join(dir, 'assets/live.svg');
  writeFileSync(file, MONO_SVG);
  const first = resolveModIcon(dir, 'assets/live.svg');
  assert.match(first ?? '', /^mono:/);

  writeFileSync(file, COLOR_SVG);
  const future = new Date(Date.now() + 5000);
  utimesSync(file, future, future);

  const second = resolveModIcon(dir, 'assets/live.svg');
  assert.match(second ?? '', /^data:image\/svg\+xml;base64,/);
});

test('resolves icons from in-memory bundle files and rail nav trees', () => {
  const files = new Map<string, Uint8Array>([
    ['assets/brand.png', new Uint8Array(PNG_1X1)],
  ]);

  assert.match(
    resolveModIconFromFiles(files, 'assets/brand.png') ?? '',
    /^data:image\/png;base64,/,
  );

  assert.equal(resolveModIconFromFiles(files, 'assets/missing.png'), undefined);

  const dir = makeModDir();
  writeFileSync(join(dir, 'assets/brand.svg'), COLOR_SVG);
  const nav = resolveModRailNavIcons(dir, {
    headerActions: [
      {id: 'a1', label: 'New', icon: 'assets/brand.svg', rpcMethod: 'x'},
    ],
    sections: [
      {
        id: 's1',
        items: [
          {
            id: 'i1',
            label: 'Parent',
            icon: 'assets/brand.svg',
            children: [{id: 'c1', label: 'Child', icon: 'git-branch'}],
          },
        ],
      },
    ],
  });

  assert.match(
    nav.headerActions?.[0]?.icon ?? '',
    /^data:image\/svg\+xml;base64,/,
  );

  assert.match(
    nav.sections[0]?.items[0]?.icon ?? '',
    /^data:image\/svg\+xml;base64,/,
  );

  assert.equal(nav.sections[0]?.items[0]?.children?.[0]?.icon, 'git-branch');
});
