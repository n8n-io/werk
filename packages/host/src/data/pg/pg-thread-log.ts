import {createHash} from 'node:crypto';

import type {CoreEvent} from '@n8n-loop/protocol';

import {
  packHistory,
  packHistoryFrom,
  unpackHistory,
} from '../../stores/thread-packing';
import {
  compactEvents,
  type ThreadLog,
  type ThreadLogPatch,
  type ThreadLogPatchResult,
  type ThreadLogRecoverResult,
} from '../../stores/workspace/thread-log';
import type {History, ThreadData} from '../../stores/workspace/types';
import {type JournalEntry, recoverThread} from '../../threads/thread-recovery';
import {
  LOCAL_ACCOUNT_ID,
  pgIntArray,
  pgTextArray,
  UNNEST_CHUNK,
} from './pg-helpers';
import {
  buildOrTsQuery,
  computeMessageTurnNumbers,
  extractMessageSearchText,
  passageTerms,
  startsTurn,
  type ThreadSearchHit,
  type ThreadSearchOptions,
} from './search-text';
import type {Sql, SqlValue} from './sql';

// Mirrors passageUser. Only these fixed aliases can be supplied, never request
// data. Session prepends context in a separate part and appends steering notes.
function passageUserSql(alias: 'u' | 'm') {
  const body = `${alias}.body`;
  const content = `(${body}->'content')`;
  return `(case when ${body} #> '{providerOptions,rokura,app}' is not null then null
   when json_typeof(${content})='string' then case
    when ${body} #>> '{providerOptions,rokura,steered}'='true' and ${body}->>'content' like '%</system_reminder>'
    then split_part(${body}->>'content', E'\\n\\n<system_reminder>', 1) else ${body}->>'content' end
   when json_typeof(${content})='array' then case when json_array_length(${content})=2
    and ${content}->0->>'type'='text' and ${content}->0->>'text' ~ '^(<context>|<system_reminder>)'
    and ${content}->1->>'type'='text' and json_typeof(${content}->1->'text')='string'
    then ${content}->1->>'text' end end)`;
}

// Requires a hits CTE scoped to $1 (account) and the live thread allowlist.
// Sharing the check prevents the older exact tool pointer route from revealing
// the existence of a match the verified reader would deny.
const ELIGIBLE_PASSAGE_THREADS = `matching as materialized (
  select l.thread_id, l.version::text || ':' || l.journal_version::text as version
  from thread_logs l where l.account_id=$1 and l.thread_id in (select thread_id from hits) and l.version>0
), eligible as materialized (
  select l.* from matching l where
  (select case when count(*) > 0 and bool_and(e.body->'intent' is null and json_typeof(e.body->'text') is not distinct from 'string')
    then array_agg(jsonb_build_array(e.body->>'type',e.body->>'text') order by e.idx) end
    from thread_events e where e.account_id=$1 and e.thread_id=l.thread_id and e.body->>'type' in ('turn.started','turn.steered'))
  = (select array_agg(jsonb_build_array(case when u.body #>> '{providerOptions,rokura,steered}'='true' then 'turn.steered' else 'turn.started' end,
    ${passageUserSql('u')}) order by u.idx)
    from thread_messages u where u.account_id=$1 and u.thread_id=l.thread_id and u.body->>'role'='user')
)`;

interface Row {
  json: string;
  hash: string;
}

/** Rows as the JSON array a read puts together: the `json` column keeps text as given, so it's the same text. */
const joinRows = (rows: readonly Row[]): string =>
  `[${rows.map(r => r.json).join(',')}]`;

/**
 * Updates a cached JSON array string (`"[r0,r1,...]"`) by keeping its first `prefixCount` elements and replacing the
 * tail with `tailRows`, avoiding O(N) re-serialization on incremental appends or tail updates.
 */
function spliceCachedJson(
  prevJson: string | undefined,
  prefixCount: number,
  prevLengths: readonly number[] | undefined,
  tailRows: readonly Row[],
): string | undefined {
  if (prefixCount === 0) return joinRows(tailRows);
  if (prevJson === undefined || !prevLengths) return undefined;

  if (tailRows.length === 0 && prefixCount === prevLengths.length) {
    return prevJson;
  }

  let base: string;

  if (prefixCount === prevLengths.length) {
    base = prevJson.slice(0, -1);
  } else {
    let dropChars = 1; // trailing ']'

    for (let i = prefixCount; i < prevLengths.length; i++) {
      dropChars += prevLengths[i]! + 1; // row + preceding ','
    }

    base = prevJson.slice(0, prevJson.length - dropChars);
  }

  if (tailRows.length === 0) return `${base}]`;

  return `${base},${tailRows.map(r => r.json).join(',')}]`;
}

/** Max threads whose incremental write-prefix state is retained in memory (LRU). */
const MAX_WRITTEN_STATE = 16;

interface WrittenState {
  historyRefs: readonly unknown[];
  msgLengths: number[];
  userCounts: number[];
  eventRefs: readonly CoreEvent[];
  evtLengths: number[];
  compactedCount: number;
  lastCompactedEvent: CoreEvent | undefined;
  openToolOutputCallIds: Set<string>;
  finishedToolCallIds: Set<string>;
}

const rowsOf = (items: readonly unknown[]): Row[] =>
  items.map(item => {
    const json = JSON.stringify(item);

    return {json, hash: createHash('sha1').update(json).digest('base64')};
  });

/** A thread's saved state as `thread_logs` has it; all 0 for a thread with nothing saved. */
interface ThreadMeta {
  version: number;
  journal: number;
  size: number;
}

/** A thread's conversation as JSON text, as of `version`: what a read parses, without asking the database again. */
interface CachedText {
  version: number;
  messages?: string;
  events?: string;
}

const textCharsOf = (text: CachedText): number =>
  (text.messages?.length ?? 0) + (text.events?.length ?? 0);

/** How much conversation text the read cache holds by default, in characters (about bytes: it's mostly ASCII). */
const THREAD_TEXT_BUDGET = 48 * 1024 * 1024;

const NO_META: ThreadMeta = {version: 0, journal: 0, size: 0};

/**
 * Threads' conversations as rows: each history message and event by position, and a running turn's journal by the
 * order its steps came. Saving a thread compares it with what's kept and rewrites from the first row that differs, so
 * the end of a long turn writes the turn, not the thread.
 *
 * Reads are cached here, as nothing else writes these tables: the data folder's lock lets one process open the
 * database, and every write goes through this object. Versions and sizes are all held (a row per thread), so the
 * checks the open-thread list makes on every access never reach the database. Recently read or written
 * conversations are held as JSON text up to `budget` characters, least recently used dropped first; a hit only
 * parses, like reading a file. Text rather than parsed objects, so every read hands out its own copy to change.
 */
export class PgThreadLog implements ThreadLog {
  /** The hashes of each thread's kept rows, as last read or written. */
  private readonly kept = new Map<
    string,
    {messages: string[]; events: string[]}
  >();

  /** Bounded LRU of last-written element references for O(tail) incremental `write()` in single-writer mode. */
  private readonly written = new Map<string, WrittenState>();

  /** Every thread's saved state, loaded whole on first use. */
  private metas: Map<string, ThreadMeta> | undefined;
  private metasLoading: Promise<Map<string, ThreadMeta>> | undefined;
  /** In-flight metadata query coalescing for shared-writer mode. */
  private readonly sharedMetaPending = new Map<string, Promise<ThreadMeta>>();

  /** Map order is recency order. */
  private readonly texts = new Map<string, CachedText>();
  private textChars = 0;
  /** Threads whose `thread_journal` is known to be empty, so repeated reads don't scan the journal table. */
  private readonly emptyJournals = new Set<string>();

  constructor(
    private readonly sql: Sql,
    private readonly budget = THREAD_TEXT_BUDGET,
    readonly accountId: string = LOCAL_ACCOUNT_ID,
    /** When true (e.g. multi-instance Cloud Run), re-validates thread metadata against Postgres so caches stay fresh. */
    private readonly sharedWriter = false,
  ) {}

  async read(id: string): Promise<ThreadData> {
    const [history, events] = await Promise.all([
      this.readHistory(id),
      this.readEvents(id),
    ]);

    return {history, events};
  }

  async readEvents(id: string): Promise<CoreEvent[]> {
    const version = (await this.meta(id)).version;
    if (version === 0) return [];
    const cached = this.cachedText(id, version);
    if (cached?.events !== undefined)
      return JSON.parse(cached.events) as CoreEvent[];

    const events = await this.bodyRows('thread_events', id);
    const latest = this.texts.get(id);
    this.keepText(id, {
      version,
      ...(latest?.version === version &&
        latest.messages !== undefined && {messages: latest.messages}),
      events,
    });

    return JSON.parse(events) as CoreEvent[];
  }

  async readHistory(id: string): Promise<History> {
    const version = (await this.meta(id)).version;
    if (version === 0) return [];
    const cached = this.cachedText(id, version);
    if (cached?.messages !== undefined)
      return unpackHistory(
        JSON.parse(cached.messages) as ThreadData['history'],
      );

    const messages = await this.bodyRows('thread_messages', id);
    const latest = this.texts.get(id);
    this.keepText(id, {
      version,
      messages,
      ...(latest?.version === version &&
        latest.events !== undefined && {events: latest.events}),
    });

    return unpackHistory(JSON.parse(messages) as ThreadData['history']);
  }

  /** How the read cache stands, for benchmarks and tests. */
  cacheStats(): {threads: number; chars: number} {
    return {threads: this.texts.size, chars: this.textChars};
  }

  private cachedText(id: string, version: number): CachedText | undefined {
    const text = this.texts.get(id);
    if (!text) return undefined;

    if (text.version !== version) {
      this.dropText(id);

      return undefined;
    }

    this.texts.delete(id);
    this.texts.set(id, text);

    return text;
  }

  private keepText(id: string, text: CachedText): void {
    this.dropText(id);
    const chars = textCharsOf(text);
    // Nothing saved yet, or bigger than the whole budget: not worth holding.
    if (text.version === 0 || chars > this.budget) return;

    this.texts.set(id, text);
    this.textChars += chars;

    for (const [oldest, t] of this.texts) {
      if (this.textChars <= this.budget) break;
      this.texts.delete(oldest);
      this.textChars -= textCharsOf(t);
    }
  }

  private dropText(id: string): void {
    const text = this.texts.get(id);
    if (!text) return;
    this.texts.delete(id);
    this.textChars -= textCharsOf(text);
  }

  /**
   * A thread's rows in order, as one JSON array put together by Postgres: parsing one string is about twice as fast as
   * a row each, which matters for threads of thousands of events. Hashes aren't fetched on read; writes look them up
   * once if needed.
   */
  private async bodyRows(
    table: 'thread_messages' | 'thread_events',
    id: string,
  ): Promise<string> {
    const result = await this.sql.query<{body: string}>(
      `select '[' || coalesce(string_agg(body::text, ',' order by idx), '') || ']' as body
       from ${table} where account_id = $1 and thread_id = $2`,
      [this.accountId, id],
    );

    const row = result[0]!;

    return row.body;
  }

  private rememberWritten(id: string, state: WrittenState): void {
    this.written.delete(id);
    this.written.set(id, state);

    while (this.written.size > MAX_WRITTEN_STATE) {
      const oldest = this.written.keys().next().value;
      if (oldest === undefined) break;
      this.written.delete(oldest);
    }
  }

  async write(id: string, data: ThreadData): Promise<void> {
    const prev = !this.sharedWriter ? this.written.get(id) : undefined;
    const prevKept = prev ? this.kept.get(id) : undefined;

    // Messages: reuse unchanged reference-identical prefix (packHistory, search text, JSON, SHA-1).
    let msgPrefix = 0;

    if (
      prev &&
      prevKept &&
      prevKept.messages.length === prev.historyRefs.length
    ) {
      const maxMsg = Math.min(data.history.length, prev.historyRefs.length);

      while (
        msgPrefix < maxMsg &&
        data.history[msgPrefix] === prev.historyRefs[msgPrefix]
      ) {
        msgPrefix++;
      }
    }

    const tailHistory =
      msgPrefix === 0 ? data.history : data.history.slice(msgPrefix);

    const tailSearchTexts = tailHistory.map(extractMessageSearchText);
    const tailTurnNums: number[] = [];
    const tailUserCounts: number[] = [];
    let userCount =
      msgPrefix > 0 && prev ? (prev.userCounts[msgPrefix - 1] ?? 0) : 0;

    for (const message of tailHistory) {
      if (startsTurn(message)) userCount++;
      tailUserCounts.push(userCount);
      tailTurnNums.push(Math.max(1, userCount));
    }

    const tailMsgRows = rowsOf(packHistoryFrom(data.history, msgPrefix));
    const msgHashes =
      msgPrefix > 0 && prevKept
        ? [
            ...prevKept.messages.slice(0, msgPrefix),
            ...tailMsgRows.map(m => m.hash),
          ]
        : tailMsgRows.map(m => m.hash);

    const msgLengths =
      msgPrefix > 0 && prev
        ? [
            ...prev.msgLengths.slice(0, msgPrefix),
            ...tailMsgRows.map(m => m.json.length),
          ]
        : tailMsgRows.map(m => m.json.length);

    const userCounts =
      msgPrefix > 0 && prev
        ? [...prev.userCounts.slice(0, msgPrefix), ...tailUserCounts]
        : tailUserCounts;

    // Events: incremental append fast-path when all previous raw event references match and the new tail
    // neither finishes an open tool.output, adds a late tool.output for an already-finished tool,
    // nor merges into a trailing assistant.delta after compaction.
    let evtPrefix = 0;
    let compactedTail: CoreEvent[] | null = null;
    let openToolOutputCallIds = new Set<string>();
    let finishedToolCallIds = new Set<string>();
    let lastCompactedEvent: CoreEvent | undefined;

    const canTryAppendEvents = (() => {
      if (
        !prev ||
        !prevKept ||
        prevKept.events.length !== prev.compactedCount ||
        data.events.length < prev.eventRefs.length
      ) {
        return false;
      }

      for (let i = 0; i < prev.eventRefs.length; i++) {
        if (data.events[i] !== prev.eventRefs[i]) return false;
      }

      const tailStart = prev.eventRefs.length;

      if (
        prev.openToolOutputCallIds.size > 0 ||
        prev.finishedToolCallIds.size > 0
      ) {
        for (let i = tailStart; i < data.events.length; i++) {
          const e = data.events[i]!;

          if (
            e.type === 'tool.finished' &&
            e.output !== undefined &&
            prev.openToolOutputCallIds.has(e.callId)
          ) {
            return false;
          }

          if (
            e.type === 'tool.output' &&
            prev.finishedToolCallIds.has(e.callId)
          ) {
            return false;
          }
        }
      }

      return true;
    })();

    if (canTryAppendEvents && prev) {
      const rawTail =
        prev.eventRefs.length === data.events.length
          ? []
          : data.events.slice(prev.eventRefs.length);

      const candidateTail = rawTail.length === 0 ? [] : compactEvents(rawTail);

      if (
        !(
          prev.lastCompactedEvent?.type === 'assistant.delta' &&
          candidateTail[0]?.type === 'assistant.delta'
        )
      ) {
        evtPrefix = prev.compactedCount;
        compactedTail = candidateTail;
        openToolOutputCallIds = new Set(prev.openToolOutputCallIds);
        finishedToolCallIds = new Set(prev.finishedToolCallIds);

        for (const e of compactedTail) {
          if (e.type === 'tool.output') openToolOutputCallIds.add(e.callId);
          else if (e.type === 'tool.finished' && e.output !== undefined)
            finishedToolCallIds.add(e.callId);
        }

        lastCompactedEvent =
          compactedTail.length > 0
            ? compactedTail[compactedTail.length - 1]
            : prev.lastCompactedEvent;
      }
    }

    if (compactedTail === null) {
      compactedTail = compactEvents(data.events);
      openToolOutputCallIds = new Set<string>();
      finishedToolCallIds = new Set<string>();

      for (const e of compactedTail) {
        if (e.type === 'tool.output') openToolOutputCallIds.add(e.callId);
        else if (e.type === 'tool.finished' && e.output !== undefined)
          finishedToolCallIds.add(e.callId);
      }

      lastCompactedEvent = compactedTail[compactedTail.length - 1];
    }

    const tailEvtRows = rowsOf(compactedTail);
    const evtHashes =
      evtPrefix > 0 && prevKept
        ? [...prevKept.events, ...tailEvtRows.map(e => e.hash)]
        : tailEvtRows.map(e => e.hash);

    const evtLengths =
      evtPrefix > 0 && prev
        ? [...prev.evtLengths, ...tailEvtRows.map(e => e.json.length)]
        : tailEvtRows.map(e => e.json.length);

    let size = 0;
    for (let i = 0; i < msgLengths.length; i++) size += msgLengths[i]!;
    for (let i = 0; i < evtLengths.length; i++) size += evtLengths[i]!;

    let version = 0;
    let journal = 0;
    const prevText = this.texts.get(id);
    this.dropText(id);

    try {
      await this.sql.transaction(async tx => {
        version = await this.writeRows(
          tx,
          id,
          msgPrefix,
          tailMsgRows,
          tailSearchTexts,
          tailTurnNums,
          evtPrefix,
          tailEvtRows,
          compactedTail,
          size,
        );

        // Hash-identical rows may predate steering-aware numbering. Correct
        // only stale pointers, without rewriting the original message bodies.
        if (tailHistory.some(m => m.role === 'user' && !startsTurn(m))) {
          await tx.query(
            `update thread_messages m set turn_num = t.num
             from unnest($3::int[]) with ordinality as t(num, pos)
             where m.account_id = $1 and m.thread_id = $2
               and m.idx = t.pos - 1 + $4::int and m.turn_num is distinct from t.num`,
            [this.accountId, id, pgIntArray(tailTurnNums), msgPrefix],
          );
        }

        // Saving the whole thread folds in any running turn's journal; clear it atomically so a crash or RPC hiccup
        // between save and clearJournal can never leave an orphan journal behind.
        const cleared = await tx.query<{idx: number}>(
          'delete from thread_journal where account_id = $1 and thread_id = $2 returning idx',
          [this.accountId, id],
        );

        if (cleared.length > 0) journal = await this.bumpJournal(tx, id);
      });
    } catch (err) {
      // Rolled back; to be safe, the next write reads what's kept from the database instead of trusting the hashes.
      this.kept.delete(id);
      this.written.delete(id);
      throw err;
    }

    this.kept.set(id, {
      messages: msgHashes,
      events: evtHashes,
    });

    if (!this.sharedWriter) {
      this.rememberWritten(id, {
        historyRefs: [...data.history],
        msgLengths,
        userCounts,
        eventRefs: [...data.events],
        evtLengths,
        compactedCount: evtHashes.length,
        lastCompactedEvent,
        openToolOutputCallIds,
        finishedToolCallIds,
      });
    }

    this.emptyJournals.add(id);
    const prevMeta = await this.meta(id);
    await this.setMeta(id, {
      ...prevMeta,
      version,
      ...(journal > 0 && {journal}),
      size,
    });

    const nextMessagesText = spliceCachedJson(
      prevText?.messages,
      msgPrefix,
      prev?.msgLengths,
      tailMsgRows,
    );

    const nextEventsText = spliceCachedJson(
      prevText?.events,
      evtPrefix,
      prev?.evtLengths,
      tailEvtRows,
    );

    if (nextMessagesText !== undefined || nextEventsText !== undefined) {
      this.keepText(id, {
        version,
        ...(nextMessagesText !== undefined && {messages: nextMessagesText}),
        ...(nextEventsText !== undefined && {events: nextEventsText}),
      });
    }
  }

  /**
   * Applies an incremental prefix-preserving patch to `thread_messages` and `thread_events` in one transaction.
   * Used by `RemoteStorage` so turns upload only new/changed rows instead of the entire conversation history.
   */
  async writePatch(
    id: string,
    patch: ThreadLogPatch,
  ): Promise<ThreadLogPatchResult> {
    if (
      !Number.isSafeInteger(patch.msgFrom) ||
      patch.msgFrom < 0 ||
      !Number.isSafeInteger(patch.evtFrom) ||
      patch.evtFrom < 0 ||
      !Array.isArray(patch.messages) ||
      !Array.isArray(patch.events)
    ) {
      throw new Error('Invalid threadLog.writePatch payload');
    }

    if (
      (patch.msgFrom > 0 || patch.evtFrom > 0) &&
      (typeof patch.baseVersion !== 'number' ||
        !Number.isSafeInteger(patch.baseVersion))
    ) {
      throw new Error(
        'Partial threadLog.writePatch requires a valid baseVersion',
      );
    }

    const msgRows = rowsOf(patch.messages.map(m => m.body));
    const evtRows = rowsOf(patch.events);

    let applied = true;
    let version = 0;
    let size = 0;
    let journal = 0;
    const prevKept = this.kept.get(id);
    this.dropText(id);

    try {
      await this.sql.transaction(async tx => {
        if (patch.baseVersion !== undefined) {
          const cur = await tx.query<{version: string}>(
            'select version::text as version from thread_logs where account_id = $1 and thread_id = $2 for update',
            [this.accountId, id],
          );

          const currentVersion = cur[0] ? Number(cur[0].version) : 0;

          if (currentVersion !== patch.baseVersion) {
            applied = false;

            return;
          }
        }

        await tx.query(
          'delete from thread_messages where account_id = $1 and thread_id = $2 and idx >= $3',
          [this.accountId, id, patch.msgFrom],
        );

        for (let i = 0; i < msgRows.length; i += UNNEST_CHUNK) {
          const chunk = msgRows.slice(i, i + UNNEST_CHUNK);
          const idxs: number[] = [];
          const hashes: string[] = [];
          const bodies: string[] = [];
          const searches: string[] = [];
          const turns: (number | null)[] = [];

          for (let j = 0; j < chunk.length; j++) {
            const r = chunk[j]!;
            const src = patch.messages[i + j]!;
            idxs.push(patch.msgFrom + i + j);
            hashes.push(r.hash);
            bodies.push(r.json);
            searches.push(src.searchText ?? '');
            turns.push(src.turnNum ?? 1);
          }

          await tx.query(
            `insert into thread_messages (account_id, thread_id, idx, hash, body, search_text, turn_num)
             select $1, $2, u.idx, u.hash, u.body::json, u.search_text, u.turn_num
             from unnest($3::int[], $4::text[], $5::text[], $6::text[], $7::int[]) as u(idx, hash, body, search_text, turn_num)`,
            [
              this.accountId,
              id,
              pgIntArray(idxs),
              pgTextArray(hashes),
              pgTextArray(bodies),
              pgTextArray(searches),
              pgIntArray(turns),
            ],
          );
        }

        await tx.query(
          'delete from thread_events where account_id = $1 and thread_id = $2 and idx >= $3',
          [this.accountId, id, patch.evtFrom],
        );

        for (let i = 0; i < evtRows.length; i += UNNEST_CHUNK) {
          const chunk = evtRows.slice(i, i + UNNEST_CHUNK);
          const idxs: number[] = [];
          const hashes: string[] = [];
          const bodies: string[] = [];
          const seqs: (number | null)[] = [];

          for (let j = 0; j < chunk.length; j++) {
            const r = chunk[j]!;
            const evt = patch.events[i + j] as {seq?: number} | undefined;
            idxs.push(patch.evtFrom + i + j);
            hashes.push(r.hash);
            bodies.push(r.json);
            seqs.push(typeof evt?.seq === 'number' ? evt.seq : null);
          }

          await tx.query(
            `insert into thread_events (account_id, thread_id, idx, hash, body, seq)
             select $1, $2, u.idx, u.hash, u.body::json, u.seq
             from unnest($3::int[], $4::text[], $5::text[], $6::int[]) as u(idx, hash, body, seq)`,
            [
              this.accountId,
              id,
              pgIntArray(idxs),
              pgTextArray(hashes),
              pgTextArray(bodies),
              pgIntArray(seqs),
            ],
          );
        }

        const sizeRows = await tx.query<{sz: string}>(
          `select (
             coalesce((select sum(octet_length(body::text)) from thread_messages where account_id = $1 and thread_id = $2), 0)
             + coalesce((select sum(octet_length(body::text)) from thread_events where account_id = $1 and thread_id = $2), 0)
           )::text as sz`,
          [this.accountId, id],
        );

        size = Number(sizeRows[0]?.sz ?? 0);

        const verRows = await tx.query<{version: string}>(
          `insert into thread_logs (account_id, thread_id, version, size) values ($1, $2, nextval('versions'), $3)
           on conflict (account_id, thread_id) do update set version = excluded.version, size = excluded.size
           returning version::text as version`,
          [this.accountId, id, size],
        );

        version = Number(verRows[0]!.version);

        const cleared = await tx.query<{idx: number}>(
          'delete from thread_journal where account_id = $1 and thread_id = $2 returning idx',
          [this.accountId, id],
        );

        if (cleared.length > 0) journal = await this.bumpJournal(tx, id);
      });
    } catch (err) {
      this.kept.delete(id);
      this.written.delete(id);
      throw err;
    }

    if (!applied) return {applied: false};

    this.written.delete(id);

    if (patch.msgFrom === 0 && patch.evtFrom === 0) {
      this.kept.set(id, {
        messages: msgRows.map(r => r.hash),
        events: evtRows.map(r => r.hash),
      });
    } else if (
      prevKept &&
      patch.msgFrom <= prevKept.messages.length &&
      patch.evtFrom <= prevKept.events.length
    ) {
      this.kept.set(id, {
        messages: [
          ...prevKept.messages.slice(0, patch.msgFrom),
          ...msgRows.map(r => r.hash),
        ],
        events: [
          ...prevKept.events.slice(0, patch.evtFrom),
          ...evtRows.map(r => r.hash),
        ],
      });
    } else {
      this.kept.delete(id);
    }

    this.emptyJournals.add(id);
    const prevMeta = await this.meta(id);
    await this.setMeta(id, {
      ...prevMeta,
      version,
      ...(journal > 0 && {journal}),
      size,
    });

    return {applied: true, version, size};
  }

  /**
   * Replays any leftover running-turn journal into the saved thread in-process so remote clients don't have to
   * download the thread, replay it locally, and upload the entire thread back over HTTP.
   */
  async recover(
    id: string,
    options?: {eventsOnly?: boolean},
  ): Promise<ThreadLogRecoverResult> {
    const eventsOnly = Boolean(options?.eventsOnly);
    const journal = await this.journal(id);

    if (journal.length === 0 || (await this.writtenElsewhere(id))) {
      const [m, events, history] = await Promise.all([
        this.meta(id),
        eventsOnly ? this.readEvents(id) : Promise.resolve(null),
        eventsOnly ? Promise.resolve(null) : this.read(id),
      ]);

      return {
        events: eventsOnly ? events! : history!.events,
        history: eventsOnly ? null : history!.history,
        recovered: false,
        version: m.version,
        size: m.size,
      };
    }

    const saved = await this.read(id);
    const {recovered, ...data} = recoverThread(saved, journal);

    if (recovered) {
      await this.write(id, data);
    } else if (journal.length > 0) {
      await this.clearJournal(id);
    }

    const m = await this.meta(id);

    return {
      events: data.events,
      history: eventsOnly ? null : data.history,
      recovered,
      version: m.version,
      size: m.size,
    };
  }

  /**
   * Saves multiple threads in a single Postgres transaction using bulk UNNEST inserts,
   * reducing dozens of round-trips per batch to a handful of statements.
   */
  async writeBatch(
    entries: readonly {id: string; data: ThreadData}[],
  ): Promise<void> {
    if (entries.length === 0) return;

    const prepared = entries.map(({id, data}) => {
      const searchTexts = data.history.map(extractMessageSearchText);
      const turnNums = computeMessageTurnNumbers(data.history);
      const messages = rowsOf(packHistory(data.history));
      const compacted = compactEvents(data.events);
      const events = rowsOf(compacted);
      const size = [...messages, ...events].reduce(
        (n, r) => n + r.json.length,
        0,
      );

      return {id, messages, searchTexts, turnNums, events, compacted, size};
    });

    for (const entry of prepared) this.dropText(entry.id);

    const versions = new Map<string, number>();

    try {
      await this.sql.transaction(async tx => {
        const ids = prepared.map(e => e.id);
        const idsArray = pgTextArray(ids);

        await tx.query(
          'delete from thread_messages where account_id = $1 and thread_id = any($2::text[])',
          [this.accountId, idsArray],
        );

        await tx.query(
          'delete from thread_events where account_id = $1 and thread_id = any($2::text[])',
          [this.accountId, idsArray],
        );

        const msgTids: string[] = [];
        const msgIdxs: number[] = [];
        const msgHashes: string[] = [];
        const msgBodies: string[] = [];
        const msgSearch: string[] = [];
        const msgTurns: number[] = [];

        const evtTids: string[] = [];
        const evtIdxs: number[] = [];
        const evtHashes: string[] = [];
        const evtBodies: string[] = [];
        const evtSeqs: (number | null)[] = [];

        for (const entry of prepared) {
          for (let i = 0; i < entry.messages.length; i++) {
            const r = entry.messages[i]!;
            msgTids.push(entry.id);
            msgIdxs.push(i);
            msgHashes.push(r.hash);
            msgBodies.push(r.json);
            msgSearch.push(entry.searchTexts[i] ?? '');
            msgTurns.push(entry.turnNums[i] ?? 1);
          }

          for (let i = 0; i < entry.events.length; i++) {
            const r = entry.events[i]!;
            evtTids.push(entry.id);
            evtIdxs.push(i);
            evtHashes.push(r.hash);
            evtBodies.push(r.json);
            evtSeqs.push(
              (entry.compacted[i] as {seq?: number} | undefined)?.seq ?? null,
            );
          }
        }

        for (let i = 0; i < msgTids.length; i += UNNEST_CHUNK) {
          const end = i + UNNEST_CHUNK;
          await tx.query(
            `insert into thread_messages (account_id, thread_id, idx, hash, body, search_text, turn_num)
             select $1, u.tid, u.idx, u.hash, u.body::json, u.search_text, u.turn_num
             from unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[], $7::int[]) as u(tid, idx, hash, body, search_text, turn_num)`,
            [
              this.accountId,
              pgTextArray(msgTids.slice(i, end)),
              pgIntArray(msgIdxs.slice(i, end)),
              pgTextArray(msgHashes.slice(i, end)),
              pgTextArray(msgBodies.slice(i, end)),
              pgTextArray(msgSearch.slice(i, end)),
              pgIntArray(msgTurns.slice(i, end)),
            ],
          );
        }

        for (let i = 0; i < evtTids.length; i += UNNEST_CHUNK) {
          const end = i + UNNEST_CHUNK;
          await tx.query(
            `insert into thread_events (account_id, thread_id, idx, hash, body, seq)
             select $1, u.tid, u.idx, u.hash, u.body::json, u.seq
             from unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::int[]) as u(tid, idx, hash, body, seq)`,
            [
              this.accountId,
              pgTextArray(evtTids.slice(i, end)),
              pgIntArray(evtIdxs.slice(i, end)),
              pgTextArray(evtHashes.slice(i, end)),
              pgTextArray(evtBodies.slice(i, end)),
              pgIntArray(evtSeqs.slice(i, end)),
            ],
          );
        }

        const res = await tx.query<{thread_id: string; version: string}>(
          `insert into thread_logs (account_id, thread_id, version, size)
           select $1, u.tid, nextval('versions'), u.sz
           from unnest($2::text[], $3::int[]) as u(tid, sz)
           on conflict (account_id, thread_id) do update set version = excluded.version, size = excluded.size
           returning thread_id, version::text as version`,
          [this.accountId, idsArray, pgIntArray(prepared.map(e => e.size))],
        );

        for (const row of res) {
          versions.set(row.thread_id, Number(row.version));
        }
      });
    } catch (err) {
      for (const entry of prepared) {
        this.kept.delete(entry.id);
        this.written.delete(entry.id);
      }

      throw err;
    }

    for (const entry of prepared) {
      const version = versions.get(entry.id) ?? 0;
      this.written.delete(entry.id);
      this.kept.set(entry.id, {
        messages: entry.messages.map(m => m.hash),
        events: entry.events.map(e => e.hash),
      });

      await this.setMeta(entry.id, {
        ...(await this.meta(entry.id)),
        version,
        size: entry.size,
      });

      this.keepText(entry.id, {
        version,
        messages: joinRows(entry.messages),
        events: joinRows(entry.events),
      });
    }
  }

  /** Replaces what changed of a thread's rows; gives its new version. */
  private async writeRows(
    tx: Sql,
    id: string,
    msgPrefix: number,
    tailMessages: readonly Row[],
    tailSearchTexts: readonly string[],
    tailTurnNums: readonly number[],
    evtPrefix: number,
    tailEvents: readonly Row[],
    compactedTail: readonly CoreEvent[],
    size: number,
  ): Promise<number> {
    const kept = this.kept.get(id) ?? (await this.keptHashes(tx, id));
    await this.rewrite(
      tx,
      'thread_messages',
      id,
      kept.messages,
      msgPrefix,
      tailMessages,
      i => [
        tailSearchTexts[i - msgPrefix] ?? '',
        tailTurnNums[i - msgPrefix] ?? 1,
      ],
    );

    await this.rewrite(
      tx,
      'thread_events',
      id,
      kept.events,
      evtPrefix,
      tailEvents,
      i => [
        (compactedTail[i - evtPrefix] as {seq?: number} | undefined)?.seq ??
          null,
      ],
    );

    const res = await tx.query<{version: string}>(
      `insert into thread_logs (account_id, thread_id, version, size) values ($1, $2, nextval('versions'), $3)
       on conflict (account_id, thread_id) do update set version = excluded.version, size = excluded.size
       returning version::text as version`,
      [this.accountId, id, size],
    );

    return Number(res[0]!.version);
  }

  async journal(id: string): Promise<JournalEntry[]> {
    if ((await this.meta(id)).journal === 0 || this.emptyJournals.has(id))
      return [];
    const rows = (
      await this.sql.query<{body: JournalEntry}>(
        'select body from thread_journal where account_id = $1 and thread_id = $2 order by idx',
        [this.accountId, id],
      )
    ).map(r => r.body);

    if (rows.length === 0) this.emptyJournals.add(id);

    return rows;
  }

  async appendJournal(id: string, entry: JournalEntry): Promise<void> {
    let journal = 0;

    await this.sql.transaction(async tx => {
      await tx.query(
        'insert into thread_journal (account_id, thread_id, body) values ($1, $2, $3)',
        [this.accountId, id, JSON.stringify(entry)],
      );

      journal = await this.bumpJournal(tx, id);
    });

    this.emptyJournals.delete(id);
    await this.setMeta(id, {...(await this.meta(id)), journal});
  }

  async clearJournal(id: string): Promise<void> {
    let journal = 0;

    await this.sql.transaction(async tx => {
      await tx.query(
        'delete from thread_journal where account_id = $1 and thread_id = $2',
        [this.accountId, id],
      );

      journal = await this.bumpJournal(tx, id);
    });

    this.emptyJournals.add(id);
    await this.setMeta(id, {...(await this.meta(id)), journal});
  }

  /**
   * Acquires or renews an expiring write lease on `id` for `owner`. Succeeds atomically when no lease exists, `owner`
   * already holds it, or the previous holder's lease has expired (`expires_at <= now`).
   */
  async acquireLease(
    id: string,
    owner: string,
    ttlMs: number,
    now?: number,
  ): Promise<boolean> {
    const rows =
      now !== undefined
        ? await this.sql.query<{owner: string}>(
            `insert into thread_leases (account_id, thread_id, owner, expires_at) values ($1, $2, $3, $4)
             on conflict (account_id, thread_id) do update
               set owner = excluded.owner, expires_at = excluded.expires_at
               where thread_leases.owner = $3 or thread_leases.expires_at <= $5
             returning owner`,
            [this.accountId, id, owner, now + ttlMs, now],
          )
        : await this.sql.query<{owner: string}>(
            `with t as (select floor(extract(epoch from clock_timestamp()) * 1000)::bigint as now_ms)
             insert into thread_leases (account_id, thread_id, owner, expires_at)
             select $1, $2, $3, t.now_ms + $4 from t
             on conflict (account_id, thread_id) do update
               set owner = excluded.owner, expires_at = excluded.expires_at
               where thread_leases.owner = $3
                  or thread_leases.expires_at <= (select now_ms from t)
             returning owner`,
            [this.accountId, id, owner, ttlMs],
          );

    return rows.length > 0 && rows[0]!.owner === owner;
  }

  async releaseLease(id: string, owner: string): Promise<void> {
    await this.sql.query(
      'delete from thread_leases where account_id = $1 and thread_id = $2 and owner = $3',
      [this.accountId, id, owner],
    );
  }

  async leaseOwner(id: string, now?: number): Promise<string | null> {
    const rows =
      now !== undefined
        ? await this.sql.query<{owner: string}>(
            'select owner from thread_leases where account_id = $1 and thread_id = $2 and expires_at > $3',
            [this.accountId, id, now],
          )
        : await this.sql.query<{owner: string}>(
            `select owner from thread_leases
             where account_id = $1 and thread_id = $2
               and expires_at > floor(extract(epoch from clock_timestamp()) * 1000)::bigint`,
            [this.accountId, id],
          );

    return rows[0]?.owner ?? null;
  }

  /** Whether another host currently holds an unexpired write lease for this thread. */
  async writtenElsewhere(id: string): Promise<boolean> {
    return (await this.leaseOwner(id)) !== null;
  }

  async version(id: string): Promise<number> {
    return (await this.meta(id)).version;
  }

  async eventsVersion(id: string): Promise<string> {
    const m = await this.meta(id);

    return `${m.version}:${m.journal}`;
  }

  async size(id: string): Promise<number> {
    return (await this.meta(id)).size;
  }

  async remove(id: string): Promise<void> {
    await this.sql.transaction(async tx => {
      for (const table of [
        'thread_messages',
        'thread_events',
        'thread_journal',
        'thread_leases',
        'thread_logs',
      ])
        await tx.query(
          `delete from ${table} where account_id = $1 and thread_id = $2`,
          [this.accountId, id],
        );
    });

    this.kept.delete(id);
    this.written.delete(id);
    this.dropText(id);
    this.emptyJournals.delete(id);
    this.metas?.delete(id);
  }

  /** Drops what it remembers, after the tables were changed behind its back. */
  forget(): void {
    this.kept.clear();
    this.written.clear();
    this.texts.clear();
    this.textChars = 0;
    this.emptyJournals.clear();
    this.metas = undefined;
    this.metasLoading = undefined;
    this.sharedMetaPending.clear();
  }

  async readEventsWithMeta(id: string): Promise<{
    events: CoreEvent[];
    journal: JournalEntry[];
    version: number;
    size: number;
  }> {
    if (!this.sharedWriter) {
      const [m, events, journal] = await Promise.all([
        this.meta(id),
        this.readEvents(id),
        this.journal(id),
      ]);

      return {events, journal, version: m.version, size: m.size};
    }

    // In shared-writer mode (Cloud Run / Postgres), read metadata, journal, and (on cache miss) events inside one
    // transaction so we pay one BEGIN/SET LOCAL/COMMIT instead of 3-4 separate transactions.
    return this.sql.transaction(async tx => {
      const metaRows = await tx.query<{
        version: string;
        journal_version: string;
        size: string;
        has_journal: boolean;
      }>(
        `select l.version::text as version, l.journal_version::text as journal_version, l.size::text as size,
                exists (select 1 from thread_journal j where j.account_id = l.account_id and j.thread_id = l.thread_id) as has_journal
         from thread_logs l where l.account_id = $1 and l.thread_id = $2`,
        [this.accountId, id],
      );

      const row = metaRows[0];
      const version = row ? Number(row.version) : 0;
      const journalVersion = row ? Number(row.journal_version) : 0;
      const size = row ? Number(row.size) : 0;
      const hasJournal = row?.has_journal ?? false;

      const existing = this.texts.get(id);

      if (existing && existing.version !== version) {
        this.dropText(id);
        this.kept.delete(id);
        this.written.delete(id);
      }

      if (row && !hasJournal) {
        this.emptyJournals.add(id);
      } else if (journalVersion !== 0) {
        this.emptyJournals.delete(id);
      }

      let events: CoreEvent[];

      if (version === 0) {
        events = [];
      } else {
        const cached = this.cachedText(id, version);

        if (cached?.events !== undefined) {
          events = JSON.parse(cached.events) as CoreEvent[];
        } else {
          const eventRows = await tx.query<{body: string}>(
            `select '[' || coalesce(string_agg(body::text, ',' order by idx), '') || ']' as body
             from thread_events where account_id = $1 and thread_id = $2`,
            [this.accountId, id],
          );

          const rawEvents = eventRows[0]!.body;
          const latest = this.texts.get(id);
          this.keepText(id, {
            version,
            ...(latest?.version === version &&
              latest.messages !== undefined && {messages: latest.messages}),
            events: rawEvents,
          });

          events = JSON.parse(rawEvents) as CoreEvent[];
        }
      }

      const journal = hasJournal
        ? (
            await tx.query<{body: JournalEntry}>(
              'select body from thread_journal where account_id = $1 and thread_id = $2 order by idx',
              [this.accountId, id],
            )
          ).map(r => r.body)
        : [];

      if (journal.length === 0) this.emptyJournals.add(id);

      return {events, journal, version, size};
    });
  }

  /** Every thread with a saved conversation or journal, for copying out. */
  async ids(): Promise<string[]> {
    const rows = await this.sql.query<{thread_id: string}>(
      'select thread_id from thread_logs where account_id = $1 order by thread_id',
      [this.accountId],
    );

    return rows.map(r => r.thread_id);
  }

  /** Every thread that currently has a non-empty running-turn journal, in one query. */
  async journalIds(): Promise<string[]> {
    const rows = await this.sql.query<{thread_id: string}>(
      'select distinct thread_id from thread_journal where account_id = $1',
      [this.accountId],
    );

    return rows.map(r => r.thread_id);
  }

  /**
   * Batched `{id, version, events}` summary for every saved thread (`version > 0`) in one query.
   * Uses a `LATERAL` B-tree lookup on `thread_events(account_id, thread_id, idx)` (where `idx` is 0-based dense),
   * making it O(threads) without scanning all event rows or reading JSON bodies.
   */
  async manifestSummary(): Promise<
    Array<{id: string; version: number; events: number}>
  > {
    const rows = await this.sql.query<{
      thread_id: string;
      version: string;
      events: string;
    }>(
      `select
         l.thread_id,
         l.version::text as version,
         coalesce(e.cnt, 0)::text as events
       from thread_logs l
       left join lateral (
         select idx + 1 as cnt
         from thread_events
         where account_id = $1 and thread_id = l.thread_id
         order by idx desc
         limit 1
       ) e on true
       where l.account_id = $1 and l.version > 0
       order by l.thread_id`,
      [this.accountId],
    );

    return rows.map(r => ({
      id: r.thread_id,
      version: Number(r.version),
      events: Number(r.events),
    }));
  }

  private async meta(id: string): Promise<ThreadMeta> {
    if (this.sharedWriter) {
      const pending = this.sharedMetaPending.get(id);
      if (pending) return pending;

      const query = (async () => {
        const rows = await this.sql.query<{
          version: string;
          journal_version: string;
          size: string;
          has_journal: boolean;
        }>(
          `select l.version::text as version, l.journal_version::text as journal_version, l.size::text as size,
                  exists (select 1 from thread_journal j where j.account_id = l.account_id and j.thread_id = l.thread_id) as has_journal
           from thread_logs l where l.account_id = $1 and l.thread_id = $2`,
          [this.accountId, id],
        );

        const row = rows[0];
        const latest: ThreadMeta = row
          ? {
              version: Number(row.version),
              journal: Number(row.journal_version),
              size: Number(row.size),
            }
          : NO_META;

        const cached = this.texts.get(id);

        if (cached && cached.version !== latest.version) {
          this.dropText(id);
          this.kept.delete(id);
          this.written.delete(id);
        }

        if (row && !row.has_journal) {
          this.emptyJournals.add(id);
        } else if (latest.journal !== 0) {
          this.emptyJournals.delete(id);
        }

        return latest;
      })().finally(() => {
        this.sharedMetaPending.delete(id);
      });

      this.sharedMetaPending.set(id, query);

      return query;
    }

    return (await this.allMetas()).get(id) ?? NO_META;
  }

  private async setMeta(id: string, meta: ThreadMeta): Promise<void> {
    if (this.sharedWriter) return;
    (await this.allMetas()).set(id, meta);
  }

  private async allMetas(): Promise<Map<string, ThreadMeta>> {
    if (this.metas) return this.metas;
    this.metasLoading ??= (async () => {
      const rows = await this.sql.query<{
        thread_id: string;
        version: string;
        journal_version: string;
        size: string;
        has_journal: boolean;
      }>(
        `select l.thread_id, l.version::text as version, l.journal_version::text as journal_version, l.size::text as size,
                exists (select 1 from thread_journal j where j.account_id = l.account_id and j.thread_id = l.thread_id) as has_journal
         from thread_logs l where l.account_id = $1`,
        [this.accountId],
      );

      const map = new Map<string, ThreadMeta>();

      for (const r of rows) {
        map.set(r.thread_id, {
          version: Number(r.version),
          journal: Number(r.journal_version),
          size: Number(r.size),
        });

        if (!r.has_journal) this.emptyJournals.add(r.thread_id);
      }

      this.metas = map;

      return map;
    })().catch(err => {
      this.metasLoading = undefined;
      throw err;
    });

    return this.metasLoading;
  }

  /** Gives the journal's new version. */
  private async bumpJournal(tx: Sql, id: string): Promise<number> {
    // A thread with only a journal (its first turn still running) has no version yet: 0 until its first save.
    const rows = await tx.query<{v: string}>(
      `insert into thread_logs (account_id, thread_id, version, journal_version) values ($1, $2, 0, nextval('versions'))
       on conflict (account_id, thread_id) do update set journal_version = excluded.journal_version
       returning journal_version::text as v`,
      [this.accountId, id],
    );

    return Number(rows[0]!.v);
  }

  private async keptHashes(
    tx: Sql,
    id: string,
  ): Promise<{messages: string[]; events: string[]}> {
    const hashes = async (table: string) => {
      const rows = await tx.query<{hash: string}>(
        `select hash from ${table} where account_id = $1 and thread_id = $2 order by idx`,
        [this.accountId, id],
      );

      return rows.map(r => r.hash);
    };

    return {
      messages: await hashes('thread_messages'),
      events: await hashes('thread_events'),
    };
  }

  /** Replaces a thread's rows from the first that differs from what's kept. */
  private async rewrite(
    tx: Sql,
    table: 'thread_messages' | 'thread_events',
    id: string,
    kept: readonly string[],
    prefixOffset: number,
    tailRows: readonly Row[],
    extra: (i: number) => SqlValue[],
  ): Promise<void> {
    let tailIdx = 0;

    while (
      tailIdx < tailRows.length &&
      prefixOffset + tailIdx < kept.length &&
      tailRows[tailIdx]!.hash === kept[prefixOffset + tailIdx]
    ) {
      tailIdx++;
    }

    const from = prefixOffset + tailIdx;
    const total = prefixOffset + tailRows.length;
    if (from === total && from === kept.length) return;

    if (from < kept.length)
      await tx.query(
        `delete from ${table} where account_id = $1 and thread_id = $2 and idx >= $3`,
        [this.accountId, id, from],
      );

    const toInsert = tailIdx === 0 ? tailRows : tailRows.slice(tailIdx);
    if (toInsert.length === 0) return;

    if (table === 'thread_events') {
      for (let i = 0; i < toInsert.length; i += UNNEST_CHUNK) {
        const chunk = toInsert.slice(i, i + UNNEST_CHUNK);
        const idxs: number[] = [];
        const hashes: string[] = [];
        const bodies: string[] = [];
        const seqs: (number | null)[] = [];

        for (let j = 0; j < chunk.length; j++) {
          const r = chunk[j]!;
          const idx = from + i + j;
          idxs.push(idx);
          hashes.push(r.hash);
          bodies.push(r.json);
          const seqVal = extra(idx)[0];
          seqs.push(typeof seqVal === 'number' ? seqVal : null);
        }

        await tx.query(
          `insert into thread_events (account_id, thread_id, idx, hash, body, seq)
           select $1, $2, u.idx, u.hash, u.body::json, u.seq
           from unnest($3::int[], $4::text[], $5::text[], $6::int[]) as u(idx, hash, body, seq)`,
          [
            this.accountId,
            id,
            pgIntArray(idxs),
            pgTextArray(hashes),
            pgTextArray(bodies),
            pgIntArray(seqs),
          ],
        );
      }
    } else {
      for (let i = 0; i < toInsert.length; i += UNNEST_CHUNK) {
        const chunk = toInsert.slice(i, i + UNNEST_CHUNK);
        const idxs: number[] = [];
        const hashes: string[] = [];
        const bodies: string[] = [];
        const searches: string[] = [];
        const turns: (number | null)[] = [];

        for (let j = 0; j < chunk.length; j++) {
          const r = chunk[j]!;
          const idx = from + i + j;
          idxs.push(idx);
          hashes.push(r.hash);
          bodies.push(r.json);
          const ext = extra(idx);
          searches.push(typeof ext[0] === 'string' ? ext[0] : '');
          turns.push(typeof ext[1] === 'number' ? ext[1] : null);
        }

        await tx.query(
          `insert into thread_messages (account_id, thread_id, idx, hash, body, search_text, turn_num)
           select $1, $2, u.idx, u.hash, u.body::json, u.search_text, u.turn_num
           from unnest($3::int[], $4::text[], $5::text[], $6::text[], $7::int[]) as u(idx, hash, body, search_text, turn_num)`,
          [
            this.accountId,
            id,
            pgIntArray(idxs),
            pgTextArray(hashes),
            pgTextArray(bodies),
            pgTextArray(searches),
            pgIntArray(turns),
          ],
        );
      }
    }
  }

  /** Experimental: return independent turns, never DISTINCT ON thread. The
   * literal mode pays for scanning retained JSON only on explicit request. */
  async passageTurns(
    ids: readonly string[],
    request:
      | {query: string; mode: 'user' | 'literal'}
      | {turns: readonly number[]},
  ): Promise<{
    turns: {
      threadId: string;
      turn: number;
      messages: History;
      anchor: number;
      version: string;
      startedAt?: string;
    }[];
    incomplete: boolean;
  }> {
    if (!ids.length) return {turns: [], incomplete: false};
    const opening = 'turns' in request;
    const literal = !opening && request.mode === 'literal';
    const terms = opening ? [] : passageTerms(request.query).slice(0, 24);

    if (
      ids.length > 4096 ||
      (opening
        ? ids.length > 8 ||
          ids.length !== request.turns.length ||
          request.turns.some(n => !Number.isSafeInteger(n) || n < 1)
        : request.query.length > 500 ||
          (literal ? request.query.trim().length < 4 : !terms.length))
    ) {
      throw new Error('Invalid passage request');
    }

    // Only fixed SQL fragments are interpolated. Positional arrays keep
    // verification scoped to exact (thread, turn) pairs, not their product.
    let predicate: string;
    let value: string;

    if (opening) {
      predicate =
        '(m.thread_id,m.turn_num) in (select * from unnest($2::text[], $3::int[]))';

      value = pgIntArray(request.turns);
    } else if (literal) {
      value = request.query;
      predicate = `((m.body->>'role'='user' and strpos(${passageUserSql('m')},$3)>0) or (m.body->>'role' in ('assistant','tool') and (
        (json_typeof(m.body->'content') = 'string' and strpos(m.body->>'content', $3) > 0)
        or exists (select 1 from json_array_elements(case when json_typeof(m.body->'content') = 'array'
          then m.body->'content' else '[]'::json end) p where
          (p->>'type' = 'text' and strpos(p->>'text', $3) > 0) or
          (p->>'type' = 'tool-result' and p->>'toolName' not in ('','memory','read_history','query_memory') and p->'output'->>'type' = 'text' and strpos(p->'output'->>'value', $3) > 0)))))`;
    } else {
      value = terms.join(' | ');
      predicate = `m.search_tsv @@ q.tsq and m.body->>'role' = 'user'`;
    }

    return this.sql.transaction(async tx => {
      await tx.exec("set local statement_timeout = '1500ms'");
      const rows = await tx.query<{
        thread_id: string;
        turn_num: number;
        anchor: number;
        version: string;
        started_at: unknown;
        messages: History | null;
      }>(
        // Authorize before ranking: a delegated hit must not displace a result or
        // change the overflow flag. Compare every prompt in order in this same
        // snapshot. Unknown layouts, app prompts and resumes fail closed.
        // A busy source marks the archive partial even on a miss. Otherwise
        // overflow and rank displacement can reveal a pending thread's hits.
        `with busy as materialized (
          select thread_id from thread_journal where account_id=$1 and thread_id=any($2::text[])
          union select thread_id from thread_leases where account_id=$1 and thread_id=any($2::text[]) and expires_at>$4
        ), hits as materialized (
          select m.thread_id, m.turn_num, min(m.idx) as hit, ${opening || literal ? '0' : 'max(ts_rank(m.search_tsv, q.tsq))'} as score
          from thread_messages m
          ${opening || literal ? '' : "cross join (select to_tsquery('english', $3) as tsq) q"}
          where m.account_id = $1 and m.thread_id = any($2::text[])
          and not exists (select 1 from busy where thread_id=m.thread_id) and ${predicate}
          group by m.thread_id, m.turn_num
        ), ${ELIGIBLE_PASSAGE_THREADS}, candidates as materialized (
          select * from hits where thread_id in (select thread_id from eligible)
          order by score desc, turn_num desc, thread_id limit 129
        ), sizes as (
          select c.*, min(m.idx) as first_idx, sum(octet_length(m.body::text)) as bytes, count(*) as n
          from candidates c left join thread_messages m on m.account_id = $1
            and m.thread_id = c.thread_id and m.turn_num = c.turn_num
          group by c.thread_id, c.turn_num, c.score, c.hit
        ), budget as (
          select *, sum(bytes) filter (where bytes <= 1048576 and n <= 256) over (order by score desc, turn_num desc, thread_id) as total from sizes
        )
        select b.score, e.version, b.thread_id, b.turn_num, b.hit - b.first_idx as anchor,
          ${
            opening
              ? `(select origin.body->'at' from thread_events origin
             where origin.account_id=$1 and origin.thread_id=b.thread_id and origin.body->>'type'='turn.started'
             order by origin.idx offset greatest(b.turn_num-1,0) limit 1)`
              : 'null'
          } as started_at,
          case when b.n <= 256 and b.bytes <= 1048576 and b.total <= 4194304
          and not exists (select 1 from thread_messages where account_id = $1 and thread_id = b.thread_id and turn_num is null)
          ${
            opening
              ? `and b.turn_num = (select count(*) from thread_messages prior
            where prior.account_id = $1 and prior.thread_id = b.thread_id and prior.idx <= b.first_idx
              and prior.body->>'role' = 'user' and (prior.body #>> '{providerOptions,rokura,steered}') is distinct from 'true')`
              : ''
          }
          then (select json_agg(body order by idx) from thread_messages
            where account_id = $1 and thread_id = b.thread_id and turn_num = b.turn_num) end as messages
        from budget b join eligible e using(thread_id)
        union all select null, '', '', 0, 0, null, null where exists (select 1 from busy)
        order by score desc nulls last, turn_num desc, thread_id`,
        [this.accountId, pgTextArray(ids), value, Date.now()],
      );

      const turns = rows
        .slice(0, 128)
        .flatMap(
          ({thread_id, turn_num, messages, anchor, version, started_at}) => {
            if (
              !turn_num ||
              !messages?.[0] ||
              !startsTurn(messages[0]) ||
              messages.slice(1).some(startsTurn)
            )
              return [];

            return [
              {
                threadId: thread_id,
                turn: Number(turn_num),
                messages,
                anchor,
                version,
                ...(typeof started_at === 'number' &&
                  Number.isSafeInteger(started_at) &&
                  started_at > 0 &&
                  started_at < 253402300800000 && {
                    startedAt: new Date(started_at).toISOString(),
                  }),
              },
            ];
          },
        );

      return {turns, incomplete: turns.length !== rows.length};
    });
  }

  /** Rare explicit lookup, not part of normal FTS. Only pointers leave Postgres. */
  async searchToolOutputs(
    query: string,
    threadIds: readonly string[],
    limit: number,
  ): Promise<Array<{threadId: string; turn: number; version: string}>> {
    if (!threadIds.length || query.trim().length < 4) return [];
    if (threadIds.length > 4096)
      throw new Error('Exact tool search unavailable');

    return this.sql.transaction(async tx => {
      await tx.exec("set local statement_timeout = '1500ms'");
      const rows = await tx.query<{
        thread_id: string;
        turn_num: number;
        version: string;
      }>(
        `with hits as materialized (select allowed.id as thread_id, allowed.priority, matches.turn_num
         from unnest($2::text[]) with ordinality as allowed(id, priority)
         cross join lateral (
           select distinct m.turn_num
           from thread_messages m
           where m.account_id = $1 and m.thread_id = allowed.id
             and m.turn_num > 0
             and m.body->>'role' in ('assistant', 'tool')
             and exists (
               select 1 from json_array_elements(
                 case when json_typeof(m.body->'content') = 'array'
                   then m.body->'content' else '[]'::json end
               ) part
               where part->>'type' = 'tool-result'
                 and part->>'toolName' not in ('','memory','read_history','query_memory')
                 and part->'output'->>'type' = 'text'
                 and strpos(part->'output'->>'value', $3) > 0
             )
           order by m.turn_num desc limit $4
         ) matches
         ), ${ELIGIBLE_PASSAGE_THREADS}
         select h.thread_id,h.turn_num,e.version from hits h join eligible e using(thread_id)
         where not exists (select 1 from thread_journal where account_id=$1 and thread_id=h.thread_id)
           and not exists (select 1 from thread_leases where account_id=$1 and thread_id=h.thread_id and expires_at>$5)
         order by h.priority, h.turn_num desc limit $4`,
        [
          this.accountId,
          pgTextArray(threadIds),
          query,
          Math.min(30, limit),
          Date.now(),
        ],
      );

      return rows.map(row => ({
        threadId: row.thread_id,
        turn: Number(row.turn_num),
        version: row.version,
      }));
    });
  }

  /**
   * Full-text search over `thread_messages` using strict `websearch_to_tsquery` first, falling back to ranked OR
   * matching (requiring >= 2 matching terms for multi-term queries so single stop/generic words don't return junk).
   * Deduplicates to the highest-ranked hit per thread inside Postgres and returns `turn_num` so callers can jump
   * straight to `read_history(thread_id, turn)`. Scoped by `account_id` (and RLS).
   */
  async search(options: ThreadSearchOptions): Promise<ThreadSearchHit[]> {
    const limit = Math.max(1, Math.min(options.limit ?? 20, 50));
    const query = options.query?.trim() ?? '';
    const hasFilter = options.threadIds !== undefined;
    if (hasFilter && options.threadIds!.length === 0) return [];

    if (!query) return [];

    const run = async (
      tsExpr: string,
      tsArg: string,
      minRank = 0,
    ): Promise<ThreadSearchHit[]> => {
      const params: SqlValue[] = [this.accountId, tsArg];
      const threadClause = hasFilter
        ? `and m.thread_id = any($${params.push(pgTextArray(options.threadIds!))}::text[])`
        : '';

      const minRankParam = params.push(minRank);
      const limitParam = params.push(limit);
      const rows = await this.sql.query<{
        thread_id: string;
        idx: number;
        turn_num: number | null;
        snippet: string;
        rank: number;
      }>(
        `with q as (select ${tsExpr} as tsq),
         matched as (
           select distinct on (m.thread_id)
             m.thread_id,
             m.idx,
             m.turn_num,
             m.search_text,
             ts_rank_cd(m.search_tsv, q.tsq, 32) as rank
           from thread_messages m, q
           where m.account_id = $1
             ${threadClause}
             and m.search_tsv @@ q.tsq
           order by m.thread_id, ts_rank_cd(m.search_tsv, q.tsq, 32) desc, m.idx desc
         )
         select
           matched.thread_id,
           matched.idx,
           matched.turn_num,
           ts_headline(
             'english',
             coalesce(matched.search_text, ''),
             q.tsq,
             'MaxFragments=2, MaxWords=30, MinWords=10, StartSel=<<, StopSel=>>'
           ) as snippet,
           matched.rank
         from matched, q
         where matched.rank >= $${minRankParam}
         order by matched.rank desc, matched.idx desc
         limit $${limitParam}`,
        params,
      );

      return rows.map(r => ({
        threadId: r.thread_id,
        idx: Number(r.idx),
        ...(r.turn_num !== null && r.turn_num !== undefined
          ? {turn: Number(r.turn_num)}
          : {}),
        snippet: r.snippet ?? '',
        rank: Number(r.rank),
      }));
    };

    const runOrMinTerms = async (
      terms: readonly string[],
      minMatches: number,
    ): Promise<ThreadSearchHit[]> => {
      const orExpr = terms.join(' | ');
      const params: SqlValue[] = [
        this.accountId,
        orExpr,
        pgTextArray(terms),
        minMatches,
      ];

      const threadClause = hasFilter
        ? `and m.thread_id = any($${params.push(pgTextArray(options.threadIds!))}::text[])`
        : '';

      const limitParam = params.push(limit);
      const rows = await this.sql.query<{
        thread_id: string;
        idx: number;
        turn_num: number | null;
        snippet: string;
        rank: number;
      }>(
        `with q as (select to_tsquery('english', $2) as tsq),
         matched as (
           select distinct on (m.thread_id)
             m.thread_id,
             m.idx,
             m.turn_num,
             m.search_text,
             ts_rank_cd(m.search_tsv, q.tsq, 32) as rank
           from thread_messages m, q
           where m.account_id = $1
             ${threadClause}
             and m.search_tsv @@ q.tsq
             and (
               select count(*)
               from unnest($3::text[]) as term
               where m.search_tsv @@ plainto_tsquery('english', term)
             ) >= $4
           order by m.thread_id, ts_rank_cd(m.search_tsv, q.tsq, 32) desc, m.idx desc
         )
         select
           matched.thread_id,
           matched.idx,
           matched.turn_num,
           ts_headline(
             'english',
             coalesce(matched.search_text, ''),
             q.tsq,
             'MaxFragments=2, MaxWords=30, MinWords=10, StartSel=<<, StopSel=>>'
           ) as snippet,
           matched.rank
         from matched, q
         order by matched.rank desc, matched.idx desc
         limit $${limitParam}`,
        params,
      );

      return rows.map(r => ({
        threadId: r.thread_id,
        idx: Number(r.idx),
        ...(r.turn_num !== null && r.turn_num !== undefined
          ? {turn: Number(r.turn_num)}
          : {}),
        snippet: r.snippet ?? '',
        rank: Number(r.rank),
      }));
    };

    const strict = await run("websearch_to_tsquery('english', $2)", query, 0);
    if (strict.length > 0) return strict;

    const orQuery = buildOrTsQuery(query);
    if (!orQuery) return [];

    // Require >= 2 matching terms (or high rank) on OR fallback so a single generic token like "project"
    // doesn't return unrelated threads for nonexistent codenames.
    const rawTerms = orQuery.split(' | ');

    if (rawTerms.length >= 2) {
      return runOrMinTerms(rawTerms, 2);
    }

    return run("to_tsquery('english', $2)", orQuery, 0.05);
  }

  /**
   * Windowed read of a single 1-based user turn from `thread_messages` without loading the entire thread into RAM.
   * Returns `null` if the thread has no `turn_num` populated yet (callers fall back to `readHistory`).
   */
  async readTurnWindow(
    id: string,
    turn: number,
  ): Promise<{messages: History; totalTurns: number} | null> {
    const stats = await this.sql.query<{
      total_turns: number | null;
      has_null: boolean;
    }>(
      `select max(turn_num) as total_turns, bool_or(turn_num is null) as has_null
       from thread_messages
       where account_id = $1 and thread_id = $2`,
      [this.accountId, id],
    );

    const row = stats[0];
    if (!row || row.total_turns === null || row.has_null) return null;

    const totalTurns = Number(row.total_turns);

    if (turn < 1 || turn > totalTurns) {
      return {messages: [], totalTurns};
    }

    const msgRows = await this.sql.query<{body: string}>(
      `select '[' || coalesce(string_agg(body::text, ',' order by idx), '') || ']' as body
       from thread_messages
       where account_id = $1 and thread_id = $2 and turn_num = $3`,
      [this.accountId, id, turn],
    );

    const raw = msgRows[0]?.body ?? '[]';

    return {
      messages: unpackHistory(JSON.parse(raw)),
      totalTurns,
    };
  }

  /**
   * Lists user turn summaries for a thread directly from Postgres without loading full assistant/tool bodies into RAM.
   */
  async listTurnSummaries(
    id: string,
    offset = 0,
    limit = 30,
  ): Promise<{
    totalTurns: number;
    turns: {turn: number; preview: string; messages: number}[];
  } | null> {
    const stats = await this.sql.query<{
      total_turns: number | null;
      has_null: boolean;
    }>(
      `select max(turn_num) as total_turns, bool_or(turn_num is null) as has_null
       from thread_messages
       where account_id = $1 and thread_id = $2`,
      [this.accountId, id],
    );

    const stat = stats[0];
    if (!stat || stat.total_turns === null || stat.has_null) return null;

    const totalTurns = Number(stat.total_turns);
    const startTurn = Math.max(1, offset + 1);
    const endTurn = Math.min(totalTurns, startTurn + Math.max(1, limit) - 1);

    if (startTurn > totalTurns) {
      return {totalTurns, turns: []};
    }

    const rows = await this.sql.query<{
      turn_num: number;
      msg_count: string;
      preview: string;
    }>(
      `select
         turn_num,
         count(*)::text as msg_count,
         coalesce((array_agg(left(coalesce(search_text, ''), 140) order by idx))[1], '') as preview
       from thread_messages
       where account_id = $1
         and thread_id = $2
         and turn_num between $3 and $4
       group by turn_num
       order by turn_num asc`,
      [this.accountId, id, startTurn, endTurn],
    );

    return {
      totalTurns,
      turns: rows.map(r => ({
        turn: Number(r.turn_num),
        preview: r.preview ?? '',
        messages: Number(r.msg_count),
      })),
    };
  }

  /**
   * Backfills `search_text` on existing `thread_messages` rows where it is NULL (idempotent).
   * Runs inside the caller's tenant-scoped `Sql` so RLS permits reading and updating the account's rows.
   */
  async backfillSearchText(batchSize = 200): Promise<number> {
    let updated = 0;

    for (;;) {
      const pending = await this.sql.query<{
        thread_id: string;
        idx: number;
        body: unknown;
      }>(
        `select thread_id, idx, body
         from thread_messages
         where account_id = $1 and search_text is null
         order by thread_id, idx
         limit $2`,
        [this.accountId, batchSize],
      );

      if (pending.length === 0) break;

      const tids: string[] = [];
      const idxs: number[] = [];
      const texts: string[] = [];

      for (const row of pending) {
        tids.push(row.thread_id);
        idxs.push(Number(row.idx));
        texts.push(extractMessageSearchText(row.body as History[number]));
      }

      await this.sql.query(
        `update thread_messages m
         set search_text = u.search_text
         from unnest($2::text[], $3::int[], $4::text[]) as u(tid, idx, search_text)
         where m.account_id = $1
           and m.thread_id = u.tid
           and m.idx = u.idx`,
        [
          this.accountId,
          pgTextArray(tids),
          pgIntArray(idxs),
          pgTextArray(texts),
        ],
      );

      updated += pending.length;
    }

    return updated;
  }
}
