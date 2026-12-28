import type {DataBackend} from '../backend';
import {withDocSyncTracking} from '../doc-sync-meta';
import type {DocumentStore, Storage} from '../storage';
import {LOCAL_ACCOUNT_ID} from './pg-helpers';
import {PgMemoryStore} from './pg-memory-store';
import {PgDocuments, PgEntryLog, PgRecords} from './pg-records';
import {PgScratchpadStorage} from './pg-scratchpad-storage';
import {PgThreadLog} from './pg-thread-log';
import type {Sql} from './sql';

export {LOCAL_ACCOUNT_ID, PgRecords, PgThreadLog};

/** True when `storage` is Postgres-backed (`PgStorage`). */
export function isPgStorage(storage: Storage): storage is PgStorage {
  return (
    'sql' in storage &&
    'accountId' in storage &&
    typeof (storage as PgStorage).sql?.transaction === 'function'
  );
}

/** Postgres storage on `sql`: every part in one database, scoped to `accountId` (default `'local'`). */
export interface PgStorage extends Storage {
  workspace: DataBackend;
  records: PgRecords;
  documents: PgDocuments;
  logs: PgEntryLog;
  threadLog: PgThreadLog;
  scratchpad: PgScratchpadStorage;
  memories(knownSecrets?: () => Iterable<string>): PgMemoryStore;
  sql: Sql;
  accountId: string;
}

/** Storage in a database; records go through `workspace` as given, e.g. split into account rows and host bindings. */
export function pgStorage(
  sql: Sql,
  options: {
    accountId?: string;
    workspace?: (records: PgRecords) => DataBackend;
    mirror?: {names: readonly string[]; to: DocumentStore};
    /** Allow `VACUUM FULL` during compaction (true only for single-user local Postgres, never shared Cloud SQL). */
    canFullVacuum?: boolean;
    /** True when multiple server instances share this Postgres database (disables single-writer cache assumptions). */
    sharedWriter?: boolean;
  } = {},
): PgStorage {
  const accountId = options.accountId ?? LOCAL_ACCOUNT_ID;
  const sharedWriter = options.sharedWriter ?? false;
  const records = new PgRecords(sql, accountId);
  const documents = withDocSyncTracking(
    new PgDocuments(sql, options.mirror, accountId, sharedWriter),
  );

  const logs = new PgEntryLog(sql, accountId);
  const threadLog = new PgThreadLog(sql, undefined, accountId, sharedWriter);
  const scratchpad = new PgScratchpadStorage(sql, accountId);

  return {
    sql,
    accountId,
    records,
    workspace: options.workspace?.(records) ?? records,
    documents,
    logs,
    threadLog,
    scratchpad,
    memories: (knownSecrets?: () => Iterable<string>) =>
      new PgMemoryStore(sql, documents, logs, accountId, knownSecrets),
    tombstones: kind => records.tombstones(kind),
    pruneTombstones: olderThanMs => records.pruneTombstones(olderThanMs),
    async compact(mode = 'standard') {
      const cmd =
        mode === 'full' && options.canFullVacuum
          ? 'vacuum full thread_logs, thread_messages, thread_events, thread_journal, thread_leases, thread_runs, thread_log_entries, thread_inbox, records, memories, memory_proposals, scratchpad_pads, scratchpad_entries'
          : 'vacuum thread_logs, thread_messages, thread_events, thread_journal, thread_leases, thread_runs, thread_log_entries, thread_inbox, records, memories, memory_proposals, scratchpad_pads, scratchpad_entries';

      try {
        await sql.query(cmd);
      } catch (err) {
        // Cloud roles without table ownership rely on Postgres autovacuum instead.
        console.warn('Database compact skipped:', err);
      }
    },
    close: () => sql.close(),
  };
}
