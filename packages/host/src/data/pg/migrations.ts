import type {Sql} from './sql';

/**
 * The schema, as numbered plain-SQL steps run once each, in order, each in its own transaction. They're written for
 * both local Postgres and Cloud SQL, so they use nothing either lacks. Add, never edit: a new column comes in a new step before
 * anything stops writing the old one, and a column is only dropped a release after nothing reads it, so an older server
 * still runs against a newer schema and a deploy can be rolled back.
 *
 * JSON is kept as `json`, not `jsonb`, so what's read back is exactly what was written, key order included.
 */
const MIGRATIONS: readonly {id: number; name: string; sql: string}[] = [
  {
    id: 1,
    name: 'storage',
    sql: `
      create sequence versions;

      -- Records (projects, threads, what's open, host bindings): one row per record, in its collection's order.
      create table records (
        kind text not null,
        id text not null,
        account_id text,
        rev bigint,
        pos bigint not null,
        data json not null,
        updated_at timestamptz not null default now(),
        primary key (kind, id)
      );
      create index records_order on records (kind, pos);

      -- Whole documents by name, such as settings.json.
      create table documents (
        name text primary key,
        body text not null,
        version bigint not null,
        updated_at timestamptz not null default now()
      );

      -- Append-only logs by stream, such as usage/2026-11.jsonl.
      create table log_entries (
        stream text not null,
        seq bigserial,
        entry json not null,
        primary key (stream, seq)
      );

      -- Threads' conversations. A thread's history messages and events are rows by position, so the end of a turn
      -- rewrites only what changed: usually the last few rows.
      create table thread_logs (
        thread_id text primary key,
        version bigint not null,
        journal_version bigint not null default 0,
        size bigint not null default 0
      );
      create table thread_messages (
        thread_id text not null,
        idx integer not null,
        hash text not null,
        body json not null,
        primary key (thread_id, idx)
      );
      create table thread_events (
        thread_id text not null,
        idx integer not null,
        seq bigint,
        hash text not null,
        body json not null,
        primary key (thread_id, idx)
      );
      create table thread_journal (
        thread_id text not null,
        idx bigserial,
        body json not null,
        primary key (thread_id, idx)
      );

      -- Facts about this database itself, e.g. whether it holds the newest copy of the data.
      create table meta (
        key text primary key,
        value json not null
      );
    `,
  },
  {
    id: 2,
    name: 'leases_and_versions',
    sql: `
      -- Expiring thread leases: only the host holding an unexpired lease runs turns for a thread.
      create table thread_leases (
        thread_id text primary key,
        owner text not null,
        expires_at bigint not null
      );

      -- Monotonic epoch for change-feed cursors across restarts / replicas.
      create sequence change_epochs;

      -- Per-collection version counter bumped on every record write so another host can detect changes cheaply.
      create table collection_versions (
        kind text primary key,
        version bigint not null
      );
    `,
  },
  {
    id: 3,
    name: 'shared_tenant_tables',
    sql: `
      -- Scope all storage tables by account_id (default 'local' for single-user local Postgres) so cloud accounts share one
      -- schema and one Postgres connection pool with Row-Level Security enforcing tenant isolation.

      update records set account_id = 'local' where account_id is null or account_id = '';
      alter table records alter column account_id set default 'local';
      alter table records alter column account_id set not null;
      alter table records drop constraint records_pkey;
      alter table records add primary key (account_id, kind, id);
      drop index if exists records_order;
      create index records_order on records (account_id, kind, pos);

      alter table documents add column account_id text not null default 'local';
      alter table documents drop constraint documents_pkey;
      alter table documents add primary key (account_id, name);

      alter table log_entries add column account_id text not null default 'local';
      alter table log_entries drop constraint log_entries_pkey;
      alter table log_entries add primary key (account_id, stream, seq);

      alter table thread_logs add column account_id text not null default 'local';
      alter table thread_logs drop constraint thread_logs_pkey;
      alter table thread_logs add primary key (account_id, thread_id);

      alter table thread_messages add column account_id text not null default 'local';
      alter table thread_messages drop constraint thread_messages_pkey;
      alter table thread_messages add primary key (account_id, thread_id, idx);

      alter table thread_events add column account_id text not null default 'local';
      alter table thread_events drop constraint thread_events_pkey;
      alter table thread_events add primary key (account_id, thread_id, idx);

      alter table thread_journal add column account_id text not null default 'local';
      alter table thread_journal drop constraint thread_journal_pkey;
      alter table thread_journal add primary key (account_id, thread_id, idx);

      alter table meta add column account_id text not null default 'local';
      alter table meta drop constraint meta_pkey;
      alter table meta add primary key (account_id, key);

      alter table thread_leases add column account_id text not null default 'local';
      alter table thread_leases drop constraint thread_leases_pkey;
      alter table thread_leases add primary key (account_id, thread_id);

      alter table collection_versions add column account_id text not null default 'local';
      alter table collection_versions drop constraint collection_versions_pkey;
      alter table collection_versions add primary key (account_id, kind);

      -- Deleted record tombstones so incremental sync does not resurrect threads or projects deleted on another device.
      create table sync_tombstones (
        account_id text not null default 'local',
        kind text not null,
        id text not null,
        deleted_at bigint not null,
        primary key (account_id, kind, id)
      );

      -- Row-Level Security: fail-closed unless the transaction sets app.account_id via set_config(..., true).
      alter table records enable row level security;
      alter table records force row level security;
      create policy tenant_isolation on records
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table documents enable row level security;
      alter table documents force row level security;
      create policy tenant_isolation on documents
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table log_entries enable row level security;
      alter table log_entries force row level security;
      create policy tenant_isolation on log_entries
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table thread_logs enable row level security;
      alter table thread_logs force row level security;
      create policy tenant_isolation on thread_logs
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table thread_messages enable row level security;
      alter table thread_messages force row level security;
      create policy tenant_isolation on thread_messages
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table thread_events enable row level security;
      alter table thread_events force row level security;
      create policy tenant_isolation on thread_events
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table thread_journal enable row level security;
      alter table thread_journal force row level security;
      create policy tenant_isolation on thread_journal
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table meta enable row level security;
      alter table meta force row level security;
      create policy tenant_isolation on meta
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table thread_leases enable row level security;
      alter table thread_leases force row level security;
      create policy tenant_isolation on thread_leases
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table collection_versions enable row level security;
      alter table collection_versions force row level security;
      create policy tenant_isolation on collection_versions
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table sync_tombstones enable row level security;
      alter table sync_tombstones force row level security;
      create policy tenant_isolation on sync_tombstones
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));
    `,
  },
  {
    id: 4,
    name: 'performance_indexes',
    sql: `
      -- Covering / lookup indexes for incremental sync, lease expiry sweeps, and event sequence lookups.
      create index if not exists thread_events_acct_thread_seq_idx
        on thread_events (account_id, thread_id, seq)
        where seq is not null;

      create index if not exists sync_tombstones_acct_deleted_idx
        on sync_tombstones (account_id, deleted_at);

      create index if not exists thread_leases_expires_idx
        on thread_leases (expires_at);
    `,
  },
  {
    id: 5,
    name: 'memories_and_thread_search',
    sql: `
      -- Dedicated table for explicit long-term memories (row-level writes + Postgres FTS), replacing whole-blob
      -- documents['memory/memory.json'] rewrites.
      create table if not exists memories (
        account_id text not null default 'local',
        id text not null,
        scope_key text not null,
        topic text not null,
        status text not null,
        pinned boolean not null default false,
        expires bigint,
        updated_at bigint not null,
        data json not null,
        search_text text not null default '',
        search_tsv tsvector generated always as (to_tsvector('english', coalesce(search_text, ''))) stored,
        primary key (account_id, id)
      );
      create index if not exists memories_scope_order_idx
        on memories (account_id, scope_key, pinned desc, updated_at desc);
      create index if not exists memories_search_tsv_idx
        on memories using gin (search_tsv);

      alter table memories enable row level security;
      alter table memories force row level security;
      create policy tenant_isolation on memories
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      -- Pending and recent memory proposals (row-level, RLS-isolated).
      create table if not exists memory_proposals (
        account_id text not null default 'local',
        id text not null,
        scope_key text not null,
        status text not null,
        created_at bigint not null,
        decided_at bigint,
        data json not null,
        primary key (account_id, id)
      );
      create index if not exists memory_proposals_status_idx
        on memory_proposals (account_id, status, created_at desc);

      alter table memory_proposals enable row level security;
      alter table memory_proposals force row level security;
      create policy tenant_isolation on memory_proposals
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      -- Full-text search index over raw thread messages (additive nullable columns so older servers still run).
      alter table thread_messages add column if not exists search_text text;
      alter table thread_messages add column if not exists search_tsv tsvector
        generated always as (to_tsvector('english', coalesce(search_text, ''))) stored;
      create index if not exists thread_messages_search_tsv_idx
        on thread_messages using gin (search_tsv);
    `,
  },
  {
    id: 6,
    name: 'org_memory_v2_and_turn_index',
    sql: `
      -- 1-based user turn number on thread_messages so FTS hits point directly to read_history(thread_id, turn)
      -- and giant-thread reads can fetch a single turn window without loading the entire thread into RAM.
      alter table thread_messages add column if not exists turn_num integer;
      create index if not exists thread_messages_turn_idx
        on thread_messages (account_id, thread_id, turn_num, idx);

      -- Multi-tenant org/team visibility & lightweight provenance on memories (additive, defaults to private).
      alter table memories add column if not exists visibility text not null default 'private';
      alter table memories add column if not exists author_id text;
      alter table memories add column if not exists source_url text;
      alter table memories add column if not exists occurred_at bigint;
      alter table memories add column if not exists superseded_by text;
      create index if not exists memories_visibility_idx
        on memories (account_id, visibility, updated_at desc);

      -- Append-only L2 org event log (Linear, Notion, Slack, GitHub, etc.) with lossless metadata + FTS.
      create table if not exists org_events (
        account_id text not null default 'local',
        id text not null,
        source_type text not null,
        external_id text not null,
        team text,
        visibility text not null default 'org',
        author_id text,
        title text not null default '',
        body text not null default '',
        source_url text,
        occurred_at bigint not null,
        ingested_at bigint not null,
        metadata json not null default '{}',
        search_tsv tsvector generated always as (
          setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
          setweight(to_tsvector('english', coalesce(body, '')), 'B')
        ) stored,
        primary key (account_id, id)
      );
      create unique index if not exists org_events_source_ext_idx
        on org_events (account_id, source_type, external_id);
      create index if not exists org_events_search_tsv_idx
        on org_events using gin (search_tsv);
      create index if not exists org_events_occurred_idx
        on org_events (account_id, occurred_at desc);
      create index if not exists org_events_team_idx
        on org_events (account_id, team, occurred_at desc);

      alter table org_events enable row level security;
      alter table org_events force row level security;
      create policy tenant_isolation on org_events
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));
    `,
  },
  {
    id: 7,
    name: 'memory_sql_views_and_visibility_rls',
    sql: `
      -- Visibility-aware RLS helper: when app.visibilities is unset/empty (single-user desktop or admin writes),
      -- all rows for the tenant remain visible; when set to a comma-separated list (e.g. 'org,team:agent'),
      -- reads are restricted at the database layer.
      drop policy if exists tenant_isolation on memories;
      create policy tenant_isolation on memories
        using (
          account_id = current_setting('app.account_id', true)
          and (
            coalesce(current_setting('app.visibilities', true), '') = ''
            or visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
          )
        )
        with check (account_id = current_setting('app.account_id', true));

      drop policy if exists tenant_isolation on org_events;
      create policy tenant_isolation on org_events
        using (
          account_id = current_setting('app.account_id', true)
          and (
            coalesce(current_setting('app.visibilities', true), '') = ''
            or visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
          )
        )
        with check (account_id = current_setting('app.account_id', true));

      -- Permanent read-only SQL views for the agent's query_memory tool (security_invoker so RLS applies,
      -- plus explicit account_id / app.visibilities predicates for defense-in-depth on superuser local PG).
      create or replace view memory_entries_view
      with (security_invoker = true) as
      select
        id,
        scope_key,
        topic,
        coalesce(data->>'text', search_text) as text,
        visibility,
        author_id,
        source_url,
        coalesce(occurred_at, updated_at) as occurred_at,
        to_char(
          to_timestamp(coalesce(occurred_at, updated_at) / 1000.0) at time zone 'UTC',
          'YYYY-MM-DD'
        ) as occurred_iso,
        superseded_by,
        updated_at,
        search_tsv
      from memories
      where status = 'active'
        and account_id = current_setting('app.account_id', true)
        and (
          coalesce(current_setting('app.visibilities', true), '') = ''
          or visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
        );

      create or replace view memory_events_view
      with (security_invoker = true) as
      select
        (m.thread_id || ':' || m.idx::text) as id,
        'thread'::text as source_type,
        m.thread_id as container_id,
        m.turn_num,
        m.idx as seq,
        coalesce(m.body->>'role', '') as role,
        coalesce(r.data->>'title', '') as title,
        coalesce(m.search_text, '') as body,
        null::text as author_id,
        coalesce(r.data->>'projectId', '') as project_id,
        null::text as team,
        coalesce(r.data->>'visibility', 'private') as visibility,
        null::text as source_url,
        coalesce((r.data->>'updatedAt')::bigint, 0) as occurred_at,
        to_char(
          to_timestamp(coalesce((r.data->>'updatedAt')::bigint, 0) / 1000.0) at time zone 'UTC',
          'YYYY-MM-DD'
        ) as occurred_iso,
        m.search_tsv
      from thread_messages m
      join records r
        on r.account_id = m.account_id
       and r.kind = 'threads'
       and r.id = m.thread_id
      where m.account_id = current_setting('app.account_id', true)
        and (
          coalesce(current_setting('app.visibilities', true), '') = ''
          or coalesce(r.data->>'visibility', 'private') = any(string_to_array(current_setting('app.visibilities', true), ','))
        )
      union all
      select
        e.id,
        e.source_type,
        coalesce(e.external_id, e.id) as container_id,
        null::integer as turn_num,
        0::integer as seq,
        null::text as role,
        e.title,
        e.body,
        e.author_id,
        null::text as project_id,
        e.team,
        e.visibility,
        e.source_url,
        e.occurred_at,
        to_char(
          to_timestamp(e.occurred_at / 1000.0) at time zone 'UTC',
          'YYYY-MM-DD'
        ) as occurred_iso,
        e.search_tsv
      from org_events e
      where e.account_id = current_setting('app.account_id', true)
        and (
          coalesce(current_setting('app.visibilities', true), '') = ''
          or e.visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
        );
    `,
  },
  {
    id: 8,
    name: 'fix_memory_events_view_threads_kind',
    sql: `
      create or replace view memory_events_view
      with (security_invoker = true) as
      select
        (m.thread_id || ':' || m.idx::text) as id,
        'thread'::text as source_type,
        m.thread_id as container_id,
        m.turn_num,
        m.idx as seq,
        coalesce(m.body->>'role', '') as role,
        coalesce(r.data->>'title', '') as title,
        coalesce(m.search_text, '') as body,
        null::text as author_id,
        coalesce(r.data->>'projectId', '') as project_id,
        null::text as team,
        coalesce(r.data->>'visibility', 'private') as visibility,
        null::text as source_url,
        coalesce((r.data->>'updatedAt')::bigint, 0) as occurred_at,
        to_char(
          to_timestamp(coalesce((r.data->>'updatedAt')::bigint, 0) / 1000.0) at time zone 'UTC',
          'YYYY-MM-DD'
        ) as occurred_iso,
        m.search_tsv
      from thread_messages m
      join records r
        on r.account_id = m.account_id
       and r.kind = 'threads'
       and r.id = m.thread_id
      where m.account_id = current_setting('app.account_id', true)
        and (
          coalesce(current_setting('app.visibilities', true), '') = ''
          or coalesce(r.data->>'visibility', 'private') = any(string_to_array(current_setting('app.visibilities', true), ','))
        )
      union all
      select
        e.id,
        e.source_type,
        coalesce(e.external_id, e.id) as container_id,
        null::integer as turn_num,
        0::integer as seq,
        null::text as role,
        e.title,
        e.body,
        e.author_id,
        null::text as project_id,
        e.team,
        e.visibility,
        e.source_url,
        e.occurred_at,
        to_char(
          to_timestamp(e.occurred_at / 1000.0) at time zone 'UTC',
          'YYYY-MM-DD'
        ) as occurred_iso,
        e.search_tsv
      from org_events e
      where e.account_id = current_setting('app.account_id', true)
        and (
          coalesce(current_setting('app.visibilities', true), '') = ''
          or e.visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
        );
    `,
  },
  {
    id: 9,
    name: 'memory_sql_reader_role_and_schema',
    sql: `
      -- Dedicated read-only schema exposing only the two agent-facing views (memories, events)
      -- with security_barrier = true and definer semantics (security_invoker = false) so a
      -- restricted role can SELECT from them without holding privileges on any underlying base
      -- tables (documents, records, etc.), and untrusted leaky predicates cannot be pushed ahead
      -- of the tenant (app.account_id) and ACL (app.visibilities) WHERE clauses.
      create schema if not exists memory_api;

      create or replace view memory_api.memories
      with (security_barrier = true) as
      select
        id,
        scope_key,
        topic,
        coalesce(data->>'text', search_text) as text,
        visibility,
        author_id,
        source_url,
        coalesce(occurred_at, updated_at) as occurred_at,
        to_char(
          to_timestamp(coalesce(occurred_at, updated_at) / 1000.0) at time zone 'UTC',
          'YYYY-MM-DD'
        ) as occurred_iso,
        superseded_by,
        updated_at,
        search_tsv
      from memories
      where status = 'active'
        and account_id = current_setting('app.account_id', true)
        and (
          coalesce(current_setting('app.visibilities', true), '') = ''
          or visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
        );

      create or replace view memory_api.events
      with (security_barrier = true) as
      select * from (
        select
          (m.thread_id || ':' || m.idx::text) as id,
          'thread'::text as source_type,
          m.thread_id as container_id,
          m.turn_num,
          m.idx as seq,
          coalesce(m.body->>'role', '') as role,
          coalesce(r.data->>'title', '') as title,
          coalesce(m.search_text, '') as body,
          null::text as author_id,
          coalesce(r.data->>'projectId', '') as project_id,
          null::text as team,
          coalesce(r.data->>'visibility', 'private') as visibility,
          null::text as source_url,
          coalesce((r.data->>'updatedAt')::bigint, 0) as occurred_at,
          to_char(
            to_timestamp(coalesce((r.data->>'updatedAt')::bigint, 0) / 1000.0) at time zone 'UTC',
            'YYYY-MM-DD'
          ) as occurred_iso,
          m.search_tsv
        from thread_messages m
        join records r
          on r.account_id = m.account_id
         and r.kind = 'threads'
         and r.id = m.thread_id
        where m.account_id = current_setting('app.account_id', true)
          and (
            coalesce(current_setting('app.visibilities', true), '') = ''
            or coalesce(r.data->>'visibility', 'private') = any(string_to_array(current_setting('app.visibilities', true), ','))
          )
        union all
        select
          e.id,
          e.source_type,
          coalesce(e.external_id, e.id) as container_id,
          null::integer as turn_num,
          0::integer as seq,
          null::text as role,
          e.title,
          e.body,
          e.author_id,
          null::text as project_id,
          e.team,
          e.visibility,
          e.source_url,
          e.occurred_at,
          to_char(
            to_timestamp(e.occurred_at / 1000.0) at time zone 'UTC',
            'YYYY-MM-DD'
          ) as occurred_iso,
          e.search_tsv
        from org_events e
        where e.account_id = current_setting('app.account_id', true)
          and (
            coalesce(current_setting('app.visibilities', true), '') = ''
            or e.visibility = any(string_to_array(current_setting('app.visibilities', true), ','))
          )
      ) as _events;

      -- Provision the restricted read-only role and lock down privileges.
      -- If loop_memory_reader is already pre-provisioned and granted to current_user (e.g. on a
      -- managed Postgres instance where the app user lacks CREATEROLE), role creation/grant is
      -- skipped; otherwise any privilege failure fails the migration loudly instead of leaving
      -- query_memory broken at runtime.
      do $$
      begin
        if not exists (select 1 from pg_roles where rolname = 'loop_memory_reader') then
          create role loop_memory_reader nologin nobypassrls nosuperuser nocreatedb nocreaterole;
        end if;
        if not pg_has_role(current_user, 'loop_memory_reader', 'MEMBER') then
          execute format('grant loop_memory_reader to %I', current_user);
        end if;
        execute format('revoke all on all tables in schema %I from public, loop_memory_reader', current_schema());
        execute format('revoke all on all sequences in schema %I from public, loop_memory_reader', current_schema());
      end
      $$;

      revoke all on schema memory_api from public;
      revoke all on all tables in schema memory_api from public;
      grant usage on schema memory_api to loop_memory_reader;
      grant select on memory_api.memories, memory_api.events to loop_memory_reader;
    `,
  },
  {
    id: 10,
    name: 'scratchpads',
    sql: `
      -- Shared scratchpad / ledger containers (e.g. status-ledger, trace-audit, or ad-hoc pads)
      -- with configurable retention TTL (up to 7 days max), scoped by account_id + RLS.
      create table if not exists scratchpad_pads (
        account_id text not null default 'local',
        id text not null,
        title text not null,
        description text not null default '',
        kind text not null default 'general',
        ttl_ms bigint not null default 604800000,
        created_at bigint not null,
        updated_at bigint not null,
        primary key (account_id, id)
      );

      -- Versioned entries inside a pad, uniquely keyed by (account_id, pad_id, entry_key) for atomic upserts.
      create table if not exists scratchpad_entries (
        account_id text not null default 'local',
        id text not null,
        pad_id text not null,
        entry_key text not null,
        content text not null default '',
        data json,
        version integer not null default 1,
        created_by text not null,
        updated_by text not null,
        created_at bigint not null,
        updated_at bigint not null,
        expires_at bigint not null,
        primary key (account_id, id),
        unique (account_id, pad_id, entry_key),
        foreign key (account_id, pad_id) references scratchpad_pads (account_id, id) on delete cascade
      );
      create index if not exists scratchpad_entries_pad_updated
        on scratchpad_entries (account_id, pad_id, updated_at desc);
      create index if not exists scratchpad_entries_expires_at
        on scratchpad_entries (account_id, expires_at);

      alter table scratchpad_pads enable row level security;
      alter table scratchpad_pads force row level security;
      create policy tenant_isolation on scratchpad_pads
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      alter table scratchpad_entries enable row level security;
      alter table scratchpad_entries force row level security;
      create policy tenant_isolation on scratchpad_entries
        using (account_id = current_setting('app.account_id', true))
        with check (account_id = current_setting('app.account_id', true));

      revoke all on scratchpad_pads, scratchpad_entries from public, loop_memory_reader;
    `,
  },
];

/** Brings the schema up to date; gives the ids it ran. */
export async function migrate(sql: Sql): Promise<number[]> {
  await sql.exec(
    'create table if not exists schema_migrations (id integer primary key, name text not null, applied_at timestamptz not null default now())',
  );

  const done = new Set(
    (await sql.query<{id: number}>('select id from schema_migrations')).map(
      r => r.id,
    ),
  );

  const ran: number[] = [];

  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;

    await sql.transaction(async tx => {
      await tx.exec(m.sql);
      await tx.query(
        'insert into schema_migrations (id, name) values ($1, $2)',
        [m.id, m.name],
      );
    });

    ran.push(m.id);
  }

  return ran;
}
