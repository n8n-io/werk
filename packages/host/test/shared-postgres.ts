import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {after, before} from 'node:test';

import {
  LOCAL_PG_URL_ENV,
  startEmbeddedPostgres,
} from '../src/data/pg/local-pg.ts';

/**
 * One private cluster per test file. openLocalPostgres isolates directories by schema
 * and gives each directory-less open a fresh schema. Keep migrations sequential within
 * the file: they also replace the database-wide memory_api views.
 */
export function sharePostgresForFile(): void {
  let dir: string | undefined;
  let cluster: Awaited<ReturnType<typeof startEmbeddedPostgres>> | undefined;
  const previous = process.env[LOCAL_PG_URL_ENV];

  before(async () => {
    dir = await mkdtemp(join(tmpdir(), 'loop-test-pg-'));
    cluster = await startEmbeddedPostgres({
      databaseDir: dir,
      persistent: false,
    });

    process.env[LOCAL_PG_URL_ENV] = cluster.url;
  });

  after(async () => {
    if (previous === undefined) delete process.env[LOCAL_PG_URL_ENV];
    else process.env[LOCAL_PG_URL_ENV] = previous;

    try {
      await cluster?.stop();
    } finally {
      if (dir) await rm(dir, {recursive: true, force: true});
    }
  });
}
