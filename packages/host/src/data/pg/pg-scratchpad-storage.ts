import {randomUUID} from 'node:crypto';

import {
  MAX_SCRATCHPAD_READ_LIMIT,
  type ScratchpadAppendEntryInput,
  type ScratchpadEntry,
  type ScratchpadPad,
  type ScratchpadReadQuery,
  type ScratchpadUpsertEntryInput,
  type ScratchpadUpsertPadInput,
} from '@n8n-werk/protocol';

import {
  assertValidScratchpadPayload,
  assertValidScratchpadTtl,
  makeAppendKey,
  normalizeSnapshot,
  padDefaults,
  parseLegacyScratchpadJson,
  ScratchpadConflictError,
  type ScratchpadSnapshot,
  type ScratchpadStorage,
} from '../scratchpad-storage';
import type {DocumentStore} from '../storage';
import {bodyJson, insertRows, LOCAL_ACCOUNT_ID} from './pg-helpers';
import type {Sql, SqlValue} from './sql';

const LEGACY_IMPORT_META_KEY = 'scratchpad_json_imported';
const LEGACY_SCRATCHPAD_FILENAME = 'scratchpad.json';

interface PgPadRow {
  id: string;
  title: string;
  description: string;
  kind: ScratchpadPad['kind'];
  ttl_ms: string | number;
  created_at: string | number;
  updated_at: string | number;
  entry_count: string | number;
}

interface PgEntryRow {
  id: string;
  pad_id: string;
  entry_key: string;
  content: string;
  data: Record<string, unknown> | string | null;
  version: string | number;
  created_by: string;
  updated_by: string;
  created_at: string | number;
  updated_at: string | number;
  expires_at: string | number;
}

function toPad(row: PgPadRow): ScratchpadPad {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    kind: row.kind,
    ttlMs: Number(row.ttl_ms),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    entryCount: Number(row.entry_count),
  };
}

function parseEntryData(
  raw: Record<string, unknown> | string | null,
): Record<string, unknown> | null {
  if (raw === null || raw === undefined) return null;

  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as unknown;

      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  return raw;
}

function toEntry(row: PgEntryRow): ScratchpadEntry {
  return {
    id: row.id,
    padId: row.pad_id,
    key: row.entry_key,
    content: row.content,
    data: parseEntryData(row.data),
    version: Number(row.version),
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    expiresAt: Number(row.expires_at),
  };
}

/**
 * Postgres-backed `ScratchpadStorage` scoped by `accountId` (compatible with both embedded-postgres and PGlite).
 * Uses row-level transactions on `scratchpad_pads` and `scratchpad_entries` for atomic upserts and expiry pruning.
 */
export class PgScratchpadStorage implements ScratchpadStorage {
  constructor(
    private readonly sql: Sql,
    private readonly accountId = LOCAL_ACCOUNT_ID,
  ) {}

  async pruneExpired(now = Date.now()): Promise<number> {
    const rows = await this.sql.query<{id: string}>(
      'delete from scratchpad_entries where account_id = $1 and expires_at <= $2 returning id',
      [this.accountId, now],
    );

    return rows.length;
  }

  async listPads(now = Date.now()): Promise<ScratchpadPad[]> {
    const rows = await this.sql.query<PgPadRow>(
      `select p.id, p.title, p.description, p.kind, p.ttl_ms, p.created_at, p.updated_at,
              count(e.id)::int as entry_count
       from scratchpad_pads p
       left join scratchpad_entries e
         on e.account_id = p.account_id
        and e.pad_id = p.id
        and e.expires_at > $2
       where p.account_id = $1
       group by p.account_id, p.id
       order by p.updated_at desc, p.id asc`,
      [this.accountId, now],
    );

    return rows.map(toPad);
  }

  private async getPadWith(
    sql: Sql,
    id: string,
    now: number,
  ): Promise<ScratchpadPad | null> {
    const rows = await sql.query<PgPadRow>(
      `select p.id, p.title, p.description, p.kind, p.ttl_ms, p.created_at, p.updated_at,
              count(e.id)::int as entry_count
       from scratchpad_pads p
       left join scratchpad_entries e
         on e.account_id = p.account_id
        and e.pad_id = p.id
        and e.expires_at > $3
       where p.account_id = $1 and p.id = $2
       group by p.account_id, p.id`,
      [this.accountId, id, now],
    );

    return rows[0] ? toPad(rows[0]) : null;
  }

  async getPad(id: string, now = Date.now()): Promise<ScratchpadPad | null> {
    return this.getPadWith(this.sql, id, now);
  }

  async upsertPad(
    input: ScratchpadUpsertPadInput,
    now = Date.now(),
  ): Promise<ScratchpadPad> {
    return this.sql.transaction(async tx => {
      await this.writePad(tx, input, now, true);

      return (await this.getPadWith(tx, input.id, now))!;
    });
  }

  // Lock the parent before checking entry versions, even when the key doesn't exist yet.
  private async writePad(
    tx: Sql,
    input: ScratchpadUpsertPadInput,
    now: number,
    updateMetadata: boolean,
  ): Promise<number> {
    const defaults = padDefaults(input);
    const rows = await tx.query<{ttl_ms: string}>(
      `insert into scratchpad_pads (account_id, id, title, description, kind, ttl_ms, created_at, updated_at)
       values ($1, $2, $3, $4, $5, $6, $7, $7)
       on conflict (account_id, id) do update set
         updated_at = greatest(scratchpad_pads.updated_at, excluded.updated_at),
         ttl_ms = coalesce($8, scratchpad_pads.ttl_ms),
         title = coalesce($9, scratchpad_pads.title),
         description = coalesce($10, scratchpad_pads.description),
         kind = coalesce($11, scratchpad_pads.kind)
       returning ttl_ms`,
      [
        this.accountId,
        input.id,
        defaults.title,
        defaults.description,
        defaults.kind,
        defaults.ttlMs,
        now,
        input.ttlMs ?? null,
        updateMetadata ? (input.title ?? null) : null,
        updateMetadata ? (input.description ?? null) : null,
        updateMetadata ? (input.kind ?? null) : null,
      ],
    );

    return Number(rows[0]!.ttl_ms);
  }

  async deletePad(id: string): Promise<boolean> {
    const rows = await this.sql.query<{id: string}>(
      'delete from scratchpad_pads where account_id = $1 and id = $2 returning id',
      [this.accountId, id],
    );

    return rows.length > 0;
  }

  async readEntries(
    query: ScratchpadReadQuery,
    now = Date.now(),
  ): Promise<ScratchpadEntry[]> {
    const clauses: string[] = [
      'account_id = $1',
      'pad_id = $2',
      'expires_at > $3',
    ];

    const params: SqlValue[] = [this.accountId, query.padId, now];

    if (query.key !== undefined) {
      params.push(query.key);
      clauses.push(`entry_key = $${params.length}`);
    }

    if (query.prefix) {
      params.push(`${query.prefix.replace(/[\\%_]/g, '\\$&')}%`);
      clauses.push(`entry_key like $${params.length} escape '\\'`);
    }

    if (query.since !== undefined) {
      params.push(query.since);
      clauses.push(`updated_at >= $${params.length}`);
    }

    if (query.search?.trim()) {
      params.push(query.search.trim());
      const matches = [
        'entry_key',
        'content',
        'created_by',
        'updated_by',
        'data::text',
      ].map(field => `strpos(lower(${field}), lower($${params.length})) > 0`);

      clauses.push(`(${matches.join(' or ')})`);
    }

    params.push(
      Math.min(
        query.limit ?? MAX_SCRATCHPAD_READ_LIMIT,
        MAX_SCRATCHPAD_READ_LIMIT,
      ),
    );

    const rows = await this.sql.query<PgEntryRow>(
      `select id, pad_id, entry_key, content, data, version, created_by, updated_by, created_at, updated_at, expires_at
       from scratchpad_entries
       where ${clauses.join(' and ')}
       order by updated_at desc, created_at desc, id desc limit $${params.length}`,
      params,
    );

    return rows.map(toEntry);
  }

  async upsertEntry(
    input: ScratchpadUpsertEntryInput,
    now = Date.now(),
  ): Promise<ScratchpadEntry> {
    assertValidScratchpadPayload(input.content, input.data);
    const entryTtlOverride =
      input.ttlMs !== undefined
        ? assertValidScratchpadTtl(input.ttlMs)
        : undefined;

    const actor = input.actor ?? 'user';

    return this.sql.transaction(async tx => {
      const ttl = await this.writePad(
        tx,
        {
          id: input.padId,
          title: input.padTitle,
          description: input.padDescription,
          kind: input.padKind,
          ttlMs: input.padTtlMs,
        },
        now,
        false,
      );

      // Remove expired rows for this pad so expired entries behave as non-existent on conflict checks.
      await tx.query(
        'delete from scratchpad_entries where account_id = $1 and pad_id = $2 and expires_at <= $3',
        [this.accountId, input.padId, now],
      );

      if (input.expectedVersion !== undefined) {
        const [existing] = await tx.query<{version: number}>(
          `select version from scratchpad_entries
           where account_id = $1 and pad_id = $2 and entry_key = $3 for update`,
          [this.accountId, input.padId, input.key],
        );

        const actual = existing?.version ?? 0;

        if (actual !== input.expectedVersion) {
          throw new ScratchpadConflictError(
            input.padId,
            input.key,
            input.expectedVersion,
            actual,
          );
        }
      }

      const entryRows = await tx.query<PgEntryRow>(
        `insert into scratchpad_entries
           (account_id, id, pad_id, entry_key, content, data, version, created_by, updated_by, created_at, updated_at, expires_at)
         values ($1, $2, $3, $4, $5, $6::json, 1, $7, $7, $8, $8, $9)
         on conflict (account_id, pad_id, entry_key) do update set
           content = case when $10 then excluded.content else scratchpad_entries.content end,
           data = case when $11 then excluded.data else scratchpad_entries.data end,
           version = scratchpad_entries.version + 1,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at,
           expires_at = excluded.expires_at
         returning id, pad_id, entry_key, content, data, version, created_by, updated_by, created_at, updated_at, expires_at`,
        [
          this.accountId,
          `sp_${randomUUID()}`,
          input.padId,
          input.key,
          input.content ?? '',
          input.data ?? null,
          actor,
          now,
          now + (entryTtlOverride ?? ttl),
          input.content !== undefined,
          input.data !== undefined,
        ],
      );

      return toEntry(entryRows[0]!);
    });
  }

  async appendEntry(
    input: ScratchpadAppendEntryInput,
    now = Date.now(),
  ): Promise<ScratchpadEntry> {
    const key = makeAppendKey(now, input.keyPrefix);

    return this.upsertEntry({...input, key, expectedVersion: 0}, now);
  }

  async deleteEntry(padId: string, keyOrId: string): Promise<boolean> {
    return this.sql.transaction(async tx => {
      await tx.query(
        'select id from scratchpad_pads where account_id = $1 and id = $2 for update',
        [this.accountId, padId],
      );

      const rows = await tx.query<{id: string}>(
        `delete from scratchpad_entries
         where account_id = $1 and pad_id = $2 and id = (
           select id from scratchpad_entries where account_id = $1 and pad_id = $2 and (entry_key = $3 or id = $3)
           order by (entry_key = $3) desc limit 1
         )
         returning id`,
        [this.accountId, padId, keyOrId],
      );

      if (rows.length > 0) {
        await tx.query(
          'update scratchpad_pads set updated_at = greatest(updated_at, $3) where account_id = $1 and id = $2',
          [this.accountId, padId, Date.now()],
        );
      }

      return rows.length > 0;
    });
  }

  async snapshot(now = Date.now()): Promise<ScratchpadSnapshot> {
    const pads = await this.listPads(now);
    const rows = await this.sql.query<PgEntryRow>(
      `select id, pad_id, entry_key, content, data, version, created_by, updated_by, created_at, updated_at, expires_at
       from scratchpad_entries
       where account_id = $1 and expires_at > $2
       order by pad_id asc, updated_at desc, id desc`,
      [this.accountId, now],
    );

    return {pads, entries: rows.map(toEntry)};
  }

  async restore(data: ScratchpadSnapshot): Promise<void> {
    await this.sql.transaction(async tx => {
      await tx.query('delete from scratchpad_pads where account_id = $1', [
        this.accountId,
      ]);

      await insertSnapshotRows(tx, this.accountId, normalizeSnapshot(data));
    });
  }
}

async function insertSnapshotRows(
  tx: Sql,
  accountId: string,
  data: ScratchpadSnapshot,
  onConflictDoNothing = false,
): Promise<void> {
  const {pads} = data;
  const suffix = onConflictDoNothing ? 'on conflict do nothing' : '';

  if (pads.length > 0) {
    await insertRows(
      tx,
      'scratchpad_pads',
      [
        'account_id',
        'id',
        'title',
        'description',
        'kind',
        'ttl_ms',
        'created_at',
        'updated_at',
      ],
      pads.map(p => [
        accountId,
        p.id,
        p.title,
        p.description,
        p.kind,
        p.ttlMs,
        p.createdAt,
        p.updatedAt,
      ]),
      suffix,
    );
  }

  if (data.entries.length > 0) {
    await insertRows(
      tx,
      'scratchpad_entries',
      [
        'account_id',
        'id',
        'pad_id',
        'entry_key',
        'content',
        'data',
        'version',
        'created_by',
        'updated_by',
        'created_at',
        'updated_at',
        'expires_at',
      ],
      data.entries.map(e => [
        accountId,
        e.id,
        e.padId,
        e.key,
        e.content,
        e.data ? bodyJson(e.data) : null,
        e.version,
        e.createdBy,
        e.updatedBy,
        e.createdAt,
        e.updatedAt,
        e.expiresAt,
      ]),
      suffix,
    );
  }
}

/**
 * One-time, idempotent import of legacy `dataDir/scratchpad.json` into Postgres `scratchpad_pads` and
 * `scratchpad_entries`. Only runs when the file exists, the import marker is not set in `meta`, and the
 * scratchpad tables for `accountId` are empty. Leaves `scratchpad.json` intact on disk.
 */
export async function importLegacyScratchpadJson(
  documents: DocumentStore,
  sql: Sql,
  accountId = LOCAL_ACCOUNT_ID,
): Promise<{pads: number; entries: number} | null> {
  if (!(await documents.version(LEGACY_SCRATCHPAD_FILENAME))) return null;

  const marker = await sql.query(
    'select key from meta where account_id = $1 and key = $2',
    [accountId, LEGACY_IMPORT_META_KEY],
  );

  if (marker.length) return null;

  const text = await documents.read(LEGACY_SCRATCHPAD_FILENAME);
  if (!text) return null;

  const parsed = parseLegacyScratchpadJson(text);

  if (!parsed) {
    console.error(
      `Legacy ${LEGACY_SCRATCHPAD_FILENAME} is not valid JSON; skipping one-time import.`,
    );

    return null;
  }

  return sql.transaction(async tx => {
    // Claim the import in the same transaction; concurrent starts cannot both import.
    const claimed = await tx.query(
      `insert into meta (account_id, key, value) values ($1, $2, $3::json)
       on conflict (account_id, key) do nothing returning key`,
      [accountId, LEGACY_IMPORT_META_KEY, {at: Date.now()}],
    );

    if (!claimed.length) return null;

    const existingPads = await tx.query<{id: string}>(
      'select id from scratchpad_pads where account_id = $1 limit 1',
      [accountId],
    );

    if (existingPads.length) return null;

    const now = Date.now();
    parsed.entries = parsed.entries.filter(e => e.expiresAt > now);
    await insertSnapshotRows(tx, accountId, parsed, true);

    return {pads: parsed.pads.length, entries: parsed.entries.length};
  });
}
