import {randomUUID} from 'node:crypto';
import {mkdir, rename, rm, writeFile} from 'node:fs/promises';
import {dirname, join} from 'node:path';

import type {HostClient} from '@n8n-loop/host';
import type {UsageRecord} from '@n8n-loop/protocol';

import type {CliOptions} from './args.ts';
import type {CliResult} from './output.ts';

/** Only the invoking process sees the paths. A failed bundle must not lose the usage file. */
export async function writeArtifacts(
  client: HostClient,
  threadId: string,
  options: CliOptions,
  calls: UsageRecord[],
): Promise<{artifacts: CliResult['artifacts']; errors: string[]}> {
  const artifacts: CliResult['artifacts'] = {};
  const errors: string[] = [];

  async function save(
    key: keyof typeof artifacts,
    path: string,
    data: () => Promise<Uint8Array> | string,
  ) {
    try {
      const dir = dirname(path);
      await mkdir(dir, {recursive: true});
      const tmp = join(dir, `.tmp-${randomUUID()}`);

      try {
        await writeFile(tmp, await data());
        await rename(tmp, path);
      } catch (err) {
        await rm(tmp, {force: true}).catch(() => {});
        throw err;
      }

      artifacts[key] = path;
    } catch (error) {
      errors.push(`${key} export failed: ${String(error)}`);
    }
  }

  if (options.exportSession)
    await save('session', options.exportSession, async () => {
      const {token} = await client.invoke('prepareThreadExport', threadId);

      return client.invoke('readThreadExport', token);
    });
  if (options.usageFile)
    await save('usage', options.usageFile, () =>
      calls.map(call => JSON.stringify(call) + '\n').join(''),
    );

  return {artifacts, errors};
}
