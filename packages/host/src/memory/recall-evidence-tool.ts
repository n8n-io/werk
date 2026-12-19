import {fail, ok, toolFromDef, type Tool} from '@n8n-loop/core';
import {z} from 'zod';

import {runMemorySql, type MemorySqlOptions} from './memory-sql-tool';

/**
 * High-level, single-call `recall_evidence` compiler over `memory_api.memories`, `memory_api.events`,
 * and `memory_api.search_events`.
 *
 * Replaces 4–10 exploratory SQL / search round-trips with one structured, budget-capped evidence pack:
 * - Parallel multi-query FTS (AND + OR fallback inside `search_events`) across multiple lexical phrasings
 * - Active curated `memories` (excluding superseded rows)
 * - Optional chronological `session_summary` index when `includeSummaries` is true or for broad/timeline intents
 * - Deduplication across queries, compact body clipping, and explicit turn/container pointers for drill-down
 */

export interface RecallEvidenceOptions extends MemorySqlOptions {
  /** Default character budget for the returned evidence pack (default 18,000). */
  maxChars?: number;
}

const DEFAULT_MAX_CHARS = 18_000;
const MAX_QUERIES = 5;
const MAX_EXCERPT_CHARS = 1_100;
const FETCH_BODY_CHARS = 32_000;

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'that',
  'this',
  'have',
  'what',
  'when',
  'where',
  'which',
  'about',
  'into',
  'your',
  'were',
  'been',
  'will',
  'would',
  'could',
  'should',
  'there',
  'their',
  'them',
  'then',
  'than',
]);

/**
 * Extracts a compact, query-centered excerpt from a potentially long message body so
 * tables, numbers, or code blocks later in the message are not lost to prefix clipping.
 */
export function extractQueryCenteredExcerpt(
  body: string,
  queries: readonly string[],
  maxChars = MAX_EXCERPT_CHARS,
): string {
  const clean = body.replace(/\s+/g, ' ').trim();
  if (clean.length <= maxChars) return clean;

  const terms = [
    ...new Set(
      queries
        .flatMap(q => q.toLowerCase().split(/[^a-z0-9_./-]+/))
        .filter(t => t.length >= 3 && !STOP_WORDS.has(t)),
    ),
  ];

  if (terms.length === 0) return `${clean.slice(0, maxChars - 1)}…`;

  const lower = clean.toLowerCase();
  const hitPositions: number[] = [];

  for (const term of terms) {
    let idx = lower.indexOf(term);
    let count = 0;

    while (idx !== -1 && count < 6) {
      hitPositions.push(idx);
      idx = lower.indexOf(term, idx + term.length);
      count++;
    }
  }

  if (hitPositions.length === 0) return `${clean.slice(0, maxChars - 1)}…`;

  hitPositions.sort((a, b) => a - b);

  const leadChars = 200;
  const windowSize = Math.max(300, maxChars - leadChars - 10);
  let bestStart = hitPositions[0]!;
  let bestCount = 0;
  let right = 0;

  for (let left = 0; left < hitPositions.length; left++) {
    const startPos = hitPositions[left]!;

    while (
      right < hitPositions.length &&
      hitPositions[right]! - startPos <= windowSize
    ) {
      right++;
    }

    const count = right - left;

    if (count > bestCount) {
      bestCount = count;
      bestStart = startPos;
    }
  }

  if (bestStart < leadChars + 120) {
    return `${clean.slice(0, maxChars - 1)}…`;
  }

  const winStart = Math.max(
    leadChars,
    bestStart - Math.floor(windowSize * 0.25),
  );

  const winEnd = Math.min(clean.length, winStart + windowSize);
  const prefix = clean.slice(0, leadChars).trimEnd();
  const middle = clean.slice(winStart, winEnd).trim();
  const suffix = winEnd < clean.length ? '…' : '';

  return `${prefix} … ${middle}${suffix}`;
}

/**
 * Selects up to `limit` events while ensuring coverage across containers (threads/sessions)
 * instead of letting one chatty thread crowd out the rest of the timeline.
 */
export function selectDiverseEvents<
  T extends {
    id: string;
    container_id: string;
    occurred_at: number;
    seq: number | null;
  },
>(
  sorted: readonly T[],
  limit: number,
  intent: 'lookup' | 'timeline' | 'summary' | 'update_check' | undefined,
): T[] {
  if (sorted.length <= limit) return [...sorted];

  const isChronological = intent === 'timeline' || intent === 'summary';
  const maxPerContainer = isChronological ? 2 : 3;

  const primary: T[] = [];
  const overflow: T[] = [];
  const perContainer = new Map<string, number>();

  for (const row of sorted) {
    const count = perContainer.get(row.container_id) ?? 0;

    if (count < maxPerContainer) {
      perContainer.set(row.container_id, count + 1);
      primary.push(row);
    } else {
      overflow.push(row);
    }
  }

  if (isChronological && primary.length > limit) {
    // Stratified sampling across the chronological span so early, middle, and late sessions all appear.
    const chrono = [...primary].sort(
      (a, b) => a.occurred_at - b.occurred_at || (a.seq ?? 0) - (b.seq ?? 0),
    );

    const sampled: T[] = [];
    const step = (chrono.length - 1) / Math.max(1, limit - 1);

    for (let i = 0; i < limit; i++) {
      sampled.push(chrono[Math.round(i * step)]!);
    }

    return sampled;
  }

  if (primary.length >= limit) {
    return primary.slice(0, limit);
  }

  const combined = [...primary, ...overflow.slice(0, limit - primary.length)];

  if (intent === 'timeline') {
    combined.sort(
      (a, b) => a.occurred_at - b.occurred_at || (a.seq ?? 0) - (b.seq ?? 0),
    );
  } else if (intent === 'update_check') {
    combined.sort(
      (a, b) => b.occurred_at - a.occurred_at || (b.seq ?? 0) - (a.seq ?? 0),
    );
  }

  return combined;
}

function sqlQuote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function parseIsoToMs(
  iso: string | undefined,
  edge: 'start' | 'end',
): number | null {
  if (!iso?.trim()) return null;
  const raw = iso.trim();
  const normalized =
    /^\d{4}-\d{2}-\d{2}$/.test(raw) && edge === 'end'
      ? `${raw}T23:59:59.999Z`
      : raw;

  const ms = Date.parse(normalized);

  return Number.isFinite(ms) ? Math.trunc(ms) : null;
}

interface EvidenceRow {
  id: string;
  source_type: string;
  container_id: string;
  turn_num: number | null;
  seq: number | null;
  role: string | null;
  title: string | null;
  body: string;
  occurred_at: number;
  occurred_iso: string;
  matchedQueries: string[];
}

export async function compileRecallEvidence(
  opts: RecallEvidenceOptions,
  input: {
    queries: readonly string[];
    intent?: 'lookup' | 'timeline' | 'summary' | 'update_check';
    sourceType?: string;
    since?: string;
    until?: string;
    limit?: number;
    includeSummaries?: boolean;
    expandContext?: boolean;
  },
): Promise<{
  text: string;
  hitCount: number;
  summaryCount: number;
  memoryCount: number;
  elapsedMs: number;
}> {
  const start = performance.now();
  const queries = [
    ...new Set(input.queries.map(q => q.trim()).filter(Boolean)),
  ].slice(0, MAX_QUERIES);

  const sinceMs = parseIsoToMs(input.since, 'start');
  const untilMs = parseIsoToMs(input.until, 'end');
  const perQueryLimit = Math.min(25, Math.max(5, input.limit ?? 12));
  const maxChars = opts.maxChars ?? DEFAULT_MAX_CHARS;
  const wantSummaries =
    input.includeSummaries ??
    (input.intent === 'summary' || input.intent === 'timeline');

  const sourceSql = input.sourceType ? sqlQuote(input.sourceType) : 'null';
  const sinceSql = sinceMs !== null ? String(sinceMs) : 'null';
  const untilSql = untilMs !== null ? String(untilMs) : 'null';

  // Run all lexical queries, active memories lookup, and optional session summaries in parallel.
  // For `update_check`, order strictly by `occurred_at desc` before the SQL limit so older strong
  // matches cannot push out a newer reversal; fall back to `search_events` (with OR fallback) if 0 rows.
  const eventPromises = queries.map(async q => {
    if (input.intent === 'update_check') {
      const recent = await runMemorySql(
        opts,
        `select id, source_type, container_id, turn_num, seq, role, title, left(body, ${FETCH_BODY_CHARS}) as body, occurred_at, occurred_iso
         from events
         where search_tsv @@ websearch_to_tsquery('english', ${sqlQuote(q)})
           ${input.sourceType ? `and source_type = ${sourceSql}` : ''}
           ${sinceMs !== null ? `and occurred_at >= ${sinceMs}` : ''}
           ${untilMs !== null ? `and occurred_at <= ${untilMs}` : ''}
         order by occurred_at desc, seq desc
         limit ${perQueryLimit}`,
      ).catch(() => ({rows: [] as Record<string, unknown>[]}));

      if (recent.rows.length > 0) return {query: q, rows: recent.rows};
    }

    const res = await runMemorySql(
      opts,
      `select id, source_type, container_id, turn_num, seq, role, title, left(body, ${FETCH_BODY_CHARS}) as body, occurred_at, occurred_iso
       from search_events(${sqlQuote(q)}, ${sourceSql}, ${sinceSql}, ${untilSql}, ${perQueryLimit})`,
    );

    return {query: q, rows: res.rows};
  });

  const memoryQuery =
    queries.length > 0
      ? `select id, topic, text, occurred_at, occurred_iso
         from memories
         where superseded_by is null
           and (${queries
             .map(
               q =>
                 `search_tsv @@ websearch_to_tsquery('english', ${sqlQuote(q)})`,
             )
             .join(' or ')})
         order by occurred_at desc nulls last, updated_at desc
         limit 12`
      : `select id, topic, text, occurred_at, occurred_iso
         from memories
         where superseded_by is null
         order by occurred_at desc nulls last, updated_at desc
         limit 12`;

  const memoryPromise = runMemorySql(opts, memoryQuery).catch(() => ({
    rows: [] as Record<string, unknown>[],
    truncated: false,
    elapsedMs: 0,
  }));

  const summaryPromise = wantSummaries
    ? runMemorySql(
        opts,
        `select container_id, title, body, occurred_at, occurred_iso
         from (
           select container_id, title, left(body, 1200) as body, occurred_at, occurred_iso
           from events
           where source_type = 'session_summary'
             ${sinceMs !== null ? `and occurred_at >= ${sinceMs}` : ''}
             ${untilMs !== null ? `and occurred_at <= ${untilMs}` : ''}
           order by occurred_at desc
           limit 30
         ) s
         order by occurred_at asc`,
      ).catch(() => ({
        rows: [] as Record<string, unknown>[],
        truncated: false,
        elapsedMs: 0,
      }))
    : Promise.resolve({
        rows: [] as Record<string, unknown>[],
        truncated: false,
        elapsedMs: 0,
      });

  const [eventResults, memResult, summaryResult] = await Promise.all([
    Promise.all(eventPromises),
    memoryPromise,
    summaryPromise,
  ]);

  // Zero-LLM fallback: when summaries/timeline are requested and no session_summary rows exist,
  // fetch a compact chronological thread index (1 line per thread) so broad queries see the full arc.
  let threadIndexRows: Record<string, unknown>[] = [];

  if (wantSummaries && summaryResult.rows.length === 0) {
    const indexRes = await runMemorySql(
      opts,
      `select container_id, title, first_iso, last_iso, turns
       from (
         select container_id,
                max(title) as title,
                min(occurred_iso) as first_iso,
                max(occurred_iso) as last_iso,
                max(turn_num) as turns,
                min(occurred_at) as first_at,
                max(occurred_at) as last_at
         from events
         where source_type = 'thread'
           ${sinceMs !== null ? `and occurred_at >= ${sinceMs}` : ''}
           ${untilMs !== null ? `and occurred_at <= ${untilMs}` : ''}
         group by container_id
         order by max(occurred_at) desc
         limit 40
       ) idx
       order by first_at asc`,
    ).catch(() => ({rows: [] as Record<string, unknown>[]}));

    threadIndexRows = indexRes.rows;
  }

  // Merge and deduplicate event rows across queries, boosting rows matched by multiple phrasings.
  const byId = new Map<string, EvidenceRow>();

  for (const {query, rows} of eventResults) {
    for (const r of rows) {
      const id = String(r.id ?? '');
      if (!id) continue;
      const existing = byId.get(id);

      if (existing) {
        if (!existing.matchedQueries.includes(query))
          existing.matchedQueries.push(query);
        continue;
      }

      byId.set(id, {
        id,
        source_type: String(r.source_type ?? ''),
        container_id: String(r.container_id ?? ''),
        turn_num:
          r.turn_num !== null && r.turn_num !== undefined
            ? Number(r.turn_num)
            : null,
        seq: r.seq !== null && r.seq !== undefined ? Number(r.seq) : null,
        role: r.role ? String(r.role) : null,
        title: r.title ? String(r.title) : null,
        body: String(r.body ?? ''),
        occurred_at: Number(r.occurred_at ?? 0),
        occurred_iso: String(r.occurred_iso ?? ''),
        matchedQueries: [query],
      });
    }
  }

  const merged = [...byId.values()];

  if (input.intent === 'timeline') {
    merged.sort(
      (a, b) => a.occurred_at - b.occurred_at || (a.seq ?? 0) - (b.seq ?? 0),
    );
  } else if (input.intent === 'update_check') {
    merged.sort(
      (a, b) => b.occurred_at - a.occurred_at || (b.seq ?? 0) - (a.seq ?? 0),
    );
  } else {
    merged.sort(
      (a, b) =>
        b.matchedQueries.length - a.matchedQueries.length ||
        b.occurred_at - a.occurred_at ||
        (b.seq ?? 0) - (a.seq ?? 0),
    );
  }

  const targetLimit = Math.min(30, Math.max(5, input.limit ?? 18));
  const topEvents = selectDiverseEvents(merged, targetLimit, input.intent);

  // Optional 1-hop context expansion for top 3 thread hits (±1 turn window)
  const expandedSnippets = new Map<string, string>();

  if (input.expandContext && topEvents.length > 0) {
    const threadHits = topEvents
      .filter(e => e.source_type === 'thread' && e.turn_num !== null)
      .slice(0, 3);

    await Promise.all(
      threadHits.map(async h => {
        const lo = Math.max(1, (h.turn_num ?? 1) - 1);
        const hi = (h.turn_num ?? 1) + 1;
        const win = await runMemorySql(
          opts,
          `select turn_num, role, left(body, ${FETCH_BODY_CHARS}) as body
           from events
           where source_type = 'thread'
             and container_id = ${sqlQuote(h.container_id)}
             and turn_num between ${lo} and ${hi}
           order by seq asc
           limit 8`,
        ).catch(() => ({rows: [] as Record<string, unknown>[]}));

        if (win.rows.length > 0) {
          expandedSnippets.set(
            h.id,
            win.rows
              .map(
                r =>
                  `  [t${r.turn_num} ${r.role}] ${extractQueryCenteredExcerpt(String(r.body ?? ''), queries, 750)}`,
              )
              .join('\n'),
          );
        }
      }),
    );
  }

  // Render compact, citation-rich evidence pack within maxChars.
  // Reserve a guaranteed share for Matching Events when hits exist so Session Summaries
  // cannot starve out the event matches.
  const sections: string[] = [];
  let usedChars = 0;

  const pushSection = (text: string, sectionCap?: number) => {
    const remaining = maxChars - usedChars;
    const cap =
      sectionCap !== undefined ? Math.min(remaining, sectionCap) : remaining;

    if (text.length > cap) {
      if (cap > 120) {
        sections.push(`${text.slice(0, cap - 20)}\n... (budget capped)`);
        usedChars += cap;
      }

      return false;
    }

    sections.push(text);
    usedChars += text.length + 2;

    return true;
  };

  const hasEvents = topEvents.length > 0;
  const memCap = hasEvents ? Math.floor(maxChars * 0.25) : undefined;
  const summaryCap = hasEvents
    ? Math.floor(maxChars * (input.intent === 'summary' ? 0.4 : 0.3))
    : undefined;

  if (memResult.rows.length > 0) {
    const memLines = memResult.rows.map(
      r => `- [${r.occurred_iso ?? 'n/a'} | ${r.topic}] ${r.text}`,
    );

    pushSection(
      `## Curated Memories (${memResult.rows.length})\n${memLines.join('\n')}`,
      memCap,
    );
  }

  if (summaryResult.rows.length > 0) {
    const sumLines = summaryResult.rows.map(
      r =>
        `- [${r.occurred_iso} | ${r.container_id} | ${r.title}] ${String(r.body ?? '').replace(/\s+/g, ' ')}`,
    );

    pushSection(
      `## Session Summaries (${summaryResult.rows.length})\n${sumLines.join('\n')}`,
      summaryCap,
    );
  } else if (threadIndexRows.length > 0) {
    const idxLines = threadIndexRows.map(
      r =>
        `- [${r.first_iso} .. ${r.last_iso} | ${r.container_id} | ${r.turns ?? '?'} turns] ${r.title ?? '(untitled)'}`,
    );

    pushSection(
      `## Chronological Thread Index (${threadIndexRows.length})\n${idxLines.join('\n')}`,
      summaryCap,
    );
  }

  if (topEvents.length > 0) {
    const evtLines = topEvents.map(e => {
      const loc =
        e.turn_num !== null
          ? `${e.container_id} turn ${e.turn_num}${e.role ? ` (${e.role})` : ''}`
          : `${e.source_type}:${e.container_id}`;

      const excerpt = extractQueryCenteredExcerpt(
        e.body,
        e.matchedQueries.length > 0 ? e.matchedQueries : queries,
      );

      const header = `- [${e.occurred_iso} | ${loc}${e.title ? ` | ${e.title}` : ''}] ${excerpt}`;
      const ctx = expandedSnippets.get(e.id);

      return ctx ? `${header}\n${ctx}` : header;
    });

    pushSection(
      `## Matching Events (${topEvents.length} of ${merged.length} unique hits)\n${evtLines.join('\n')}`,
    );
  }

  if (sections.length === 0) {
    sections.push('(no matching memories or events found)');
  }

  return {
    text: sections.join('\n\n'),
    hitCount: topEvents.length,
    summaryCount: summaryResult.rows.length,
    memoryCount: memResult.rows.length,
    elapsedMs: performance.now() - start,
  };
}

const RECALL_EVIDENCE_DOC = `Single-call evidence compiler over org memories and events (RLS + ACL enforced).
Pass 1–5 varied lexical queries (synonyms, identifiers, entity names) to retrieve a deduplicated, budget-capped evidence pack in ONE tool call.
Use \`intent: 'timeline'\` for chronological ordering, \`intent: 'update_check'\` for newest-first reversal checks, \`intent: 'summary'\` to include chronological session summaries, and \`expandContext: true\` to include ±1 turn context around the top 3 hits.
Follow up with \`read_history(thread_id, turn)\` when you need exact full-turn text, code, numbers, or surrounding turns.`;

export const RECALL_EVIDENCE_GUIDANCE =
  "When recalling decisions, timelines, reversals, or cross-thread/org history, start with `recall_evidence` (1–5 varied lexical queries in one call) to retrieve active memories, session summaries, and query-centered event excerpts with thread IDs and turn numbers. Use `intent: 'timeline'` for chronological ordering, `intent: 'update_check'` for newest-first reversal checks, `intent: 'summary'` for broad/multi-session overviews, and `expandContext: true` for ±1 surrounding turns. Because `recall_evidence` returns excerpts, inspect candidate turns in full with `read_history(thread_id, turn)` whenever exact code, wording, numbers, dates, preferences, or contradictions matter. Always check for later updates (`intent: 'update_check'`), and if no returned evidence directly supports an answer, state that clearly rather than guessing or extrapolating. Use `memory` to remember, update, or forget durable facts, or for simple topic lookups.";

/** Creates the high-level `recall_evidence` tool for an agent session. */
export function recallEvidenceTool(opts: RecallEvidenceOptions): Tool {
  return toolFromDef({
    description: RECALL_EVIDENCE_DOC,
    concurrent: true,
    schema: z.object({
      queries: z
        .array(z.string().min(1))
        .min(1)
        .max(MAX_QUERIES)
        .describe(
          '1 to 5 lexical search queries covering exact terms, synonyms, and entity names.',
        ),
      intent: z
        .enum(['lookup', 'timeline', 'summary', 'update_check'])
        .optional()
        .describe(
          'Ranking mode: lookup (multi-query overlap + recency), timeline (oldest first), summary (include session summaries), update_check (newest first).',
        ),
      sourceType: z
        .string()
        .optional()
        .describe(
          "Optional source_type filter, e.g. 'thread' or 'session_summary'.",
        ),
      since: z
        .string()
        .optional()
        .describe('Optional ISO date/timestamp lower bound (inclusive).'),
      until: z
        .string()
        .optional()
        .describe('Optional ISO date/timestamp upper bound (inclusive).'),
      limit: z
        .number()
        .int()
        .min(5)
        .max(30)
        .optional()
        .describe('Max matching events to include (default 18).'),
      includeSummaries: z
        .boolean()
        .optional()
        .describe(
          'Include chronological session_summary rows alongside event hits.',
        ),
      expandContext: z
        .boolean()
        .optional()
        .describe(
          'Include ±1 surrounding turn context for the top 3 thread hits.',
        ),
    }),
    async run(input) {
      const start = performance.now();

      try {
        const res = await compileRecallEvidence(opts, input);
        opts.onQuery?.({
          elapsedMs: res.elapsedMs,
          rows: res.hitCount,
          truncated: false,
          ok: true,
        });

        return ok(
          res.text,
          `${res.hitCount} events, ${res.memoryCount} memories (${Math.round(res.elapsedMs)}ms)`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        opts.onQuery?.({
          elapsedMs: performance.now() - start,
          rows: 0,
          truncated: false,
          ok: false,
          error: msg,
        });

        return fail(`recall_evidence error: ${msg}`);
      }
    },
  });
}
