import {existsSync, readFileSync, renameSync, rmSync} from 'node:fs';
import {join} from 'node:path';

import type {PGlite} from '@electric-sql/pglite';

import {migrate} from './migrations';
import {ServerSql} from './server-sql';
import {type Sql, type SqlValue, param} from './sql';

/**
 * Expected PostgreSQL major version for our bundled `embedded-postgres` (PG 17).
 * Previous desktop releases used `@electric-sql/pglite@0.5.17`, which wrote PG 18 WASM clusters into `database/pg`.
 */
const EMBEDDED_PG_MAJOR = '17';

/** Backup folder name for the legacy PGlite data directory after successful migration. */
const LEGACY_PGLITE_BACKUP = 'pg-pglite-backup';

/** Staging folder name used while building the new Postgres 17 cluster before atomic swap. */
const MIGRATING_PG_DIR = 'pg-migrating';

/**
 * Tables copied verbatim during a PGlite -> embedded Postgres 17 upgrade, in logical order.
 * Generated columns (`search_tsv`) are omitted so Postgres 17 recomputes them on insert.
 * Sequences (`versions`, `change_epochs`, `log_entries_seq_seq`, `thread_journal_idx_seq`) are synced afterwards.
 */
const COPY_TABLES: readonly {name: string; columns: readonly string[]}[] = [
  {
    name: 'records',
    columns: ['account_id', 'kind', 'id', 'rev', 'pos', 'data', 'updated_at'],
  },
  {
    name: 'documents',
    columns: ['account_id', 'name', 'body', 'version', 'updated_at'],
  },
  {
    name: 'log_entries',
    columns: ['account_id', 'stream', 'seq', 'entry'],
  },
  {
    name: 'thread_logs',
    columns: ['account_id', 'thread_id', 'version', 'journal_version', 'size'],
  },
  {
    name: 'thread_messages',
    columns: [
      'account_id',
      'thread_id',
      'idx',
      'hash',
      'body',
      'search_text',
      'turn_num',
    ],
  },
  {
    name: 'thread_events',
    columns: ['account_id', 'thread_id', 'idx', 'seq', 'hash', 'body'],
  },
  {
    name: 'thread_journal',
    columns: ['account_id', 'thread_id', 'idx', 'body'],
  },
  {
    name: 'meta',
    columns: ['account_id', 'key', 'value'],
  },
  {
    name: 'thread_leases',
    columns: ['account_id', 'thread_id', 'owner', 'expires_at'],
  },
  {
    name: 'collection_versions',
    columns: ['account_id', 'kind', 'version'],
  },
  {
    name: 'sync_tombstones',
    columns: ['account_id', 'kind', 'id', 'deleted_at'],
  },
  {
    name: 'memories',
    columns: [
      'account_id',
      'id',
      'scope_key',
      'topic',
      'status',
      'pinned',
      'expires',
      'updated_at',
      'data',
      'search_text',
      'visibility',
      'author_id',
      'source_url',
      'occurred_at',
      'superseded_by',
    ],
  },
  {
    name: 'memory_proposals',
    columns: [
      'account_id',
      'id',
      'scope_key',
      'status',
      'created_at',
      'decided_at',
      'data',
    ],
  },
  {
    name: 'org_events',
    columns: [
      'account_id',
      'id',
      'source_type',
      'external_id',
      'team',
      'visibility',
      'author_id',
      'title',
      'body',
      'source_url',
      'occurred_at',
      'ingested_at',
      'metadata',
    ],
  },
];

/** Returns the PostgreSQL major version string recorded in `pgDir/PG_VERSION`, or null if absent. */
function readPgVersion(pgDir: string): string | null {
  const versionFile = join(pgDir, 'PG_VERSION');
  if (!existsSync(versionFile)) return null;

  try {
    return readFileSync(versionFile, 'utf8').trim() || null;
  } catch {
    return null;
  }
}

/** True when `pgDir` is a legacy PGlite PG 18 cluster that needs one-time migration to embedded Postgres 17. */
export function needsPgliteMigration(pgDir: string): boolean {
  const version = readPgVersion(pgDir);

  return version !== null && version !== EMBEDDED_PG_MAJOR;
}

/** Minimal `Sql` wrapper around PGlite used solely during the one-time upgrade migration. */
class PgliteReadSql implements Sql {
  constructor(private readonly db: PGlite) {}

  async query<T = Record<string, unknown>>(
    text: string,
    params: readonly SqlValue[] = [],
  ): Promise<T[]> {
    const res = await this.db.query<T>(text, params.map(param));

    return res.rows;
  }

  async exec(text: string): Promise<void> {
    await this.db.exec(text);
  }

  async transaction<T>(fn: (tx: Sql) => Promise<T>): Promise<T> {
    return this.db.transaction(async pgTx => {
      const txSql: Sql = {
        query: async <R = Record<string, unknown>>(
          text: string,
          params: readonly SqlValue[] = [],
        ): Promise<R[]> => {
          const res = await pgTx.query<R>(text, params.map(param));

          return res.rows;
        },
        exec: async text => {
          await pgTx.exec(text);
        },
        transaction: nested => nested(txSql),
        close: async () => {},
      };

      return fn(txSql);
    });
  }

  async close(): Promise<void> {
    await this.db.close();
  }
}

export interface PgliteMigrationResult {
  tableRows: Record<string, number>;
  totalRows: number;
  ms: number;
  backupDir: string;
}

/**
 * Migrates an on-disk legacy PGlite cluster (`pgDir`, PG 18) into a fresh embedded Postgres 17 cluster:
 * 1. Opens the PGlite cluster (read-only after ensuring schema migrations match).
 * 2. Starts a fresh embedded Postgres 17 cluster in a sibling `pg-migrating` folder and runs `migrate()`.
 * 3. Copies every table (batched, bypassing RLS with `set_config('row_security', 'off', true)` in the destination
 *    transaction so all `account_id`s are preserved verbatim) and syncs all sequences.
 * 4. Stops both clusters and atomically swaps `pg` -> `pg-pglite-backup` and `pg-migrating` -> `pg`.
 *
 * If anything fails before the swap, `pgDir` is untouched and `pg-migrating` is removed.
 */
export async function migratePgliteCluster(
  pgDir: string,
  startCluster: (databaseDir: string) => Promise<{
    url: string;
    stop: () => Promise<void>;
  }>,
): Promise<PgliteMigrationResult> {
  const started = performance.now();
  const parentDir = join(pgDir, '..');
  const stagingDir = join(parentDir, MIGRATING_PG_DIR);
  const backupDir = join(parentDir, LEGACY_PGLITE_BACKUP);

  // Clean up any leftover staging directory from a previously interrupted migration attempt.
  rmSync(stagingDir, {recursive: true, force: true});

  console.error(
    `[pg] detected legacy PGlite cluster (PG_VERSION=${readPgVersion(pgDir)}) at ${pgDir}; migrating to embedded Postgres ${EMBEDDED_PG_MAJOR}...`,
  );

  // Clear stale postmaster.pid if the old PGlite process was killed ungracefully.
  const stalePid = join(pgDir, 'postmaster.pid');

  if (existsSync(stalePid)) {
    try {
      rmSync(stalePid, {force: true});
    } catch {
      // Ignore; PGlite will handle or report.
    }
  }

  // Open legacy PGlite database. Use relaxedDurability so we don't waste fsyncs on a database we're retiring.
  const {PGlite} = await import('@electric-sql/pglite');
  const pglite = new PGlite(pgDir, {relaxedDurability: true});
  await pglite.waitReady;

  let cluster: {url: string; stop: () => Promise<void>} | null = null;
  let destSql: ServerSql | null = null;

  try {
    const srcSql = new PgliteReadSql(pglite);
    // Bring source schema up to date if it was on an older migration id so every column exists.
    // Ignore errors only if the DB is somehow read-only; otherwise we want exact column parity.
    await migrate(srcSql);

    // Start fresh embedded Postgres 17 cluster in stagingDir.
    cluster = await startCluster(stagingDir);
    destSql = new ServerSql(cluster.url);
    await migrate(destSql);

    // Disable synchronous_commit on staging during bulk load for ~3x faster migration (we stop cleanly and swap
    // atomically only after full verification, so crash durability during staging is unnecessary).
    await destSql.exec('set synchronous_commit = off');

    // Discover which accounts exist in source (RLS is forced on tenant tables).
    // `SET LOCAL row_security = off` works for superuser (`postgres`) even with FORCE RLS.
    const tableRows: Record<string, number> = {};
    let totalRows = 0;

    for (const table of COPY_TABLES) {
      const colList = table.columns.join(', ');
      let tableCount = 0;

      // Stream/paginate large tables (thread_messages / thread_events can hold hundreds of MBs)
      // in chunks of 2000 rows using ctid ordering so we keep memory bounded while minimizing round-trips.
      const pageSize = 2000;
      const batchSize = 250;
      let lastCtid: string | null = null;

      await destSql.transaction(async destTx => {
        await destTx.exec('set local row_security = off');
        await destTx.exec('set local synchronous_commit = off');

        while (true) {
          const rows = await srcSql.transaction(async tx => {
            await tx.exec('set local row_security = off');

            if (lastCtid === null) {
              return tx.query<Record<string, unknown>>(
                `select ctid::text as __ctid, ${colList} from ${table.name} order by ctid limit ${pageSize}`,
              );
            }

            return tx.query<Record<string, unknown>>(
              `select ctid::text as __ctid, ${colList} from ${table.name} where ctid > $1::tid order by ctid limit ${pageSize}`,
              [lastCtid],
            );
          });

          if (rows.length === 0) break;
          lastCtid = String(rows[rows.length - 1]!.__ctid);

          for (let offset = 0; offset < rows.length; offset += batchSize) {
            const chunk = rows.slice(offset, offset + batchSize);
            const params: SqlValue[] = [];
            const tuples: string[] = [];

            for (const row of chunk) {
              const placeholders: string[] = [];

              for (const col of table.columns) {
                params.push(serializeCell(row[col]));
                placeholders.push(`$${params.length}`);
              }

              tuples.push(`(${placeholders.join(', ')})`);
            }

            await destTx.query(
              `insert into ${table.name} (${colList}) values ${tuples.join(', ')}`,
              params,
            );
          }

          tableCount += rows.length;
          if (rows.length < pageSize) break;
        }
      });

      tableRows[table.name] = tableCount;
      totalRows += tableCount;
    }

    // Sync sequences so new versions/seqs/epochs never collide with migrated rows.
    const seqs = await srcSql.transaction(async tx => {
      await tx.exec('set local row_security = off');
      const v = await tx.query<{last_value: string; is_called: boolean}>(
        'select last_value::text as last_value, is_called from versions',
      );

      const e = await tx.query<{last_value: string; is_called: boolean}>(
        'select last_value::text as last_value, is_called from change_epochs',
      );

      const logSeq = await tx.query<{max: string | null}>(
        'select max(seq)::text as max from log_entries',
      );

      const journalIdx = await tx.query<{max: string | null}>(
        'select max(idx)::text as max from thread_journal',
      );

      return {
        versions: v[0],
        changeEpochs: e[0],
        logSeq: logSeq[0]?.max ?? null,
        journalIdx: journalIdx[0]?.max ?? null,
      };
    });

    await destSql.transaction(async tx => {
      await tx.exec('set local row_security = off');

      if (seqs.versions) {
        await tx.query('select setval($1, $2::bigint, $3)', [
          'versions',
          seqs.versions.last_value,
          seqs.versions.is_called,
        ]);
      }

      if (seqs.changeEpochs) {
        await tx.query('select setval($1, $2::bigint, $3)', [
          'change_epochs',
          seqs.changeEpochs.last_value,
          seqs.changeEpochs.is_called,
        ]);
      }

      if (seqs.logSeq !== null) {
        await tx.query(
          `select setval(pg_get_serial_sequence('log_entries', 'seq'), $1::bigint, true)`,
          [seqs.logSeq],
        );
      }

      if (seqs.journalIdx !== null) {
        await tx.query(
          `select setval(pg_get_serial_sequence('thread_journal', 'idx'), $1::bigint, true)`,
          [seqs.journalIdx],
        );
      }
    });

    // Verify destination row counts match source for every table before swapping.
    for (const table of COPY_TABLES) {
      const destCount = await destSql.transaction(async tx => {
        await tx.exec('set local row_security = off');
        const r = await tx.query<{count: string}>(
          `select count(*)::text as count from ${table.name}`,
        );

        return Number(r[0]?.count ?? 0);
      });

      if (destCount !== tableRows[table.name]) {
        throw new Error(
          `PGlite migration count mismatch on ${table.name}: source=${tableRows[table.name]}, dest=${destCount}`,
        );
      }
    }

    // Close both databases cleanly before swapping folders.
    await destSql.close();
    destSql = null;
    await cluster.stop();
    cluster = null;
    await pglite.close();

    // Atomic directory swap: keep old PGlite cluster in `pg-pglite-backup` in case anything ever needs rescue.
    rmSync(backupDir, {recursive: true, force: true});
    renameSync(pgDir, backupDir);

    try {
      renameSync(stagingDir, pgDir);
    } catch (swapErr) {
      // Roll back the rename if moving stagingDir into place failed.
      renameSync(backupDir, pgDir);
      throw swapErr;
    }

    const ms = Math.round(performance.now() - started);
    console.error(
      `[pg] migrated PGlite -> embedded Postgres ${EMBEDDED_PG_MAJOR} in ${ms} ms (${totalRows} rows: ${JSON.stringify(tableRows)})`,
    );

    return {tableRows, totalRows, ms, backupDir};
  } catch (err) {
    if (destSql) await destSql.close().catch(() => {});
    if (cluster) await cluster.stop().catch(() => {});
    await pglite.close().catch(() => {});
    rmSync(stagingDir, {recursive: true, force: true});
    throw err;
  }
}

/** Converts a cell returned by PGlite into a `SqlValue` accepted by `pg` (`ServerSql`). */
function serializeCell(value: unknown): SqlValue {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();

  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  return JSON.stringify(value);
}
