import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {basename, join} from 'node:path';
import {test} from 'node:test';

import {parse, stringify} from 'yaml';

import {finalizeMacMetadata} from './release-mac-metadata.mjs';

const sha512 = bytes => createHash('sha512').update(bytes).digest('base64');

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'loop-mac-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const manifest = join(dir, 'latest-mac.yml');
  const zip = join(dir, 'Loop-1.2.3-mac.zip');
  const dmg = join(dir, 'Loop-1.2.3-mac.dmg');
  writeFileSync(zip, 'zip');
  writeFileSync(dmg, 'dmg with notarization ticket');

  const info = {
    version: '1.2.3',
    files: [
      {url: basename(zip), size: 3, sha512: sha512('zip')},
      {url: basename(dmg), size: 3, sha512: sha512('dmg')},
    ],
    path: basename(zip),
    sha512: sha512('zip'),
    releaseDate: '2026-12-18T00:42:06.909Z',
  };

  writeFileSync(manifest, stringify(info));

  return {files: {manifest, zip, dmg, version: info.version}, info};
}

test('replaces only the DMG size and SHA-512 with the final bytes', async t => {
  const {files, info} = fixture(t);
  await finalizeMacMetadata(files);
  const bytes = readFileSync(files.dmg);
  info.files[1].size = bytes.length;
  info.files[1].sha512 = sha512(bytes);
  assert.deepEqual(parse(readFileSync(files.manifest, 'utf8')), info);
});

test('rejects a modified ZIP even when its size is unchanged', async t => {
  const {files} = fixture(t);
  const original = readFileSync(files.manifest, 'utf8');
  writeFileSync(files.zip, 'bad');
  await assert.rejects(finalizeMacMetadata(files), /ZIP metadata/);
  assert.equal(readFileSync(files.manifest, 'utf8'), original);
});

test('rejects stale, incomplete or conflicting update metadata', async t => {
  const {files, info} = fixture(t);
  const [zip, dmg] = info.files;

  for (const change of [
    {version: '1.2.2'},
    {files: []},
    {files: [dmg]},
    {files: [zip, dmg, dmg]},
    {files: [zip, {...dmg, url: 'other.dmg'}]},
    {files: [{...zip, size: 10}, dmg]},
    {sha512: 'wrong'},
    {path: dmg.url},
  ]) {
    const original = stringify({...info, ...change});
    writeFileSync(files.manifest, original);
    await assert.rejects(finalizeMacMetadata(files), /latest-mac\.yml/);
    assert.equal(readFileSync(files.manifest, 'utf8'), original);
  }
});

test('appends the stapled DMG entry when latest-mac.yml comes from a prepackaged ZIP build', async t => {
  const {files, info} = fixture(t);
  const [zipEntry] = info.files;
  writeFileSync(files.manifest, stringify({...info, files: [zipEntry]}));
  await finalizeMacMetadata(files);
  const bytes = readFileSync(files.dmg);
  assert.deepEqual(parse(readFileSync(files.manifest, 'utf8')), {
    ...info,
    files: [
      zipEntry,
      {url: basename(files.dmg), sha512: sha512(bytes), size: bytes.length},
    ],
  });
});

test('refuses to publish an empty DMG', async t => {
  const {files} = fixture(t);
  writeFileSync(files.dmg, '');
  await assert.rejects(finalizeMacMetadata(files), /Empty release file/);
});
