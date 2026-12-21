import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile, writeFile} from 'node:fs/promises';
import {basename} from 'node:path';

import {parseDocument} from 'yaml';

async function fileMetadata(path) {
  const hash = createHash('sha512');
  let size = 0;

  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    size += chunk.length;
  }

  if (!size) throw new Error(`Empty release file ${path}`);

  return {size, sha512: hash.digest('base64')};
}

// Electron Builder writes latest-mac.yml before stapling changes the DMG bytes.
export async function finalizeMacMetadata({manifest, version, dmg, zip}) {
  const document = parseDocument(await readFile(manifest, 'utf8'));
  if (document.errors.length) throw document.errors[0];
  const info = document.toJS();

  if (info?.version !== version || !Array.isArray(info.files)) {
    throw new Error(`Expected update metadata for ${version} in ${manifest}`);
  }

  const dmgIndex = info.files.findIndex(file => file?.url === basename(dmg));
  const zipEntry = info.files.find(file => file?.url === basename(zip));

  if (dmgIndex < 0 || !zipEntry || info.files.length !== 2) {
    throw new Error(
      `Expected one DMG and one ZIP for ${version} in ${manifest}`,
    );
  }

  // The updater uses the ZIP. Its entry and legacy top-level fields must still match.
  const archive = await fileMetadata(zip);

  if (
    zipEntry.size !== archive.size ||
    zipEntry.sha512 !== archive.sha512 ||
    info.path !== zipEntry.url ||
    info.sha512 !== archive.sha512
  ) {
    throw new Error(`ZIP metadata in ${manifest} does not match ${zip}`);
  }

  const stapled = await fileMetadata(dmg);
  document.setIn(['files', dmgIndex, 'size'], stapled.size);
  document.setIn(['files', dmgIndex, 'sha512'], stapled.sha512);
  await writeFile(manifest, document.toString({lineWidth: 0}));
}
