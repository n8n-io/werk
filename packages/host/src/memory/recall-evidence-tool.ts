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
  /** Default character budget for the returned evidence pack (default 14,000). */
  maxChars?: number;
}

const DEFAULT_MAX_CHARS = 14_000;
const MAX_QUERIES = 5;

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
  const eventPromises = queries.map(q =>
    runMemorySql(
      opts,
      `select id, source_type, container_id, turn_num, seq, role, title, left(body, 900) as body, occurred_at, occurred_iso
       from search_events(${sqlQuote(q)}, ${sourceSql}, ${sinceSql}, ${untilSql}, ${perQueryLimit})`,
    ).then(res => ({query: q, rows: res.rows})),
  );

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
        `select container_id, title, left(body, 1200) as body, occurred_at, occurred_iso
         from events
         where source_type = 'session_summary'
           ${sinceMs !== null ? `and occurred_at >= ${sinceMs}` : ''}
           ${untilMs !== null ? `and occurred_at <= ${untilMs}` : ''}
         order by occurred_at asc
         limit 30`,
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

  const topEvents = merged.slice(
    0,
    Math.min(30, Math.max(10, input.limit ?? 18)),
  );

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
          `select turn_num, role, left(body, 600) as body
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
                  `  [t${r.turn_num} ${r.role}] ${String(r.body ?? '').replace(/\s+/g, ' ')}`,
              )
              .join('\n'),
          );
        }
      }),
    );
  }

  // Render compact, citation-rich evidence pack within maxChars.
  const sections: string[] = [];
  let usedChars = 0;

  const pushSection = (text: string) => {
    if (usedChars + text.length > maxChars) {
      const remaining = maxChars - usedChars;

      if (remaining > 120) {
        sections.push(`${text.slice(0, remaining - 20)}\n... (budget capped)`);
        usedChars = maxChars;
      }

      return false;
    }

    sections.push(text);
    usedChars += text.length + 2;

    return true;
  };

  if (memResult.rows.length > 0) {
    const memLines = memResult.rows.map(
      r => `- [${r.occurred_iso ?? 'n/a'} | ${r.topic}] ${r.text}`,
    );

    pushSection(
      `## Curated Memories (${memResult.rows.length})\n${memLines.join('\n')}`,
    );
  }

  if (summaryResult.rows.length > 0) {
    const sumLines = summaryResult.rows.map(
      r =>
        `- [${r.occurred_iso} | ${r.container_id} | ${r.title}] ${String(r.body ?? '').replace(/\s+/g, ' ')}`,
    );

    pushSection(
      `## Session Summaries (${summaryResult.rows.length})\n${sumLines.join('\n')}`,
    );
  }

  if (topEvents.length > 0) {
    const evtLines = topEvents.map(e => {
      const loc =
        e.turn_num !== null
          ? `${e.container_id} turn ${e.turn_num}${e.role ? ` (${e.role})` : ''}`
          : `${e.source_type}:${e.container_id}`;

      const header = `- [${e.occurred_iso} | ${loc}${e.title ? ` | ${e.title}` : ''}] ${e.body.replace(/\s+/g, ' ')}`;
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
Pass 1–5 varied lexical queries (synonyms, identifiers, entity names) to retrieve a deduplicated, budget-capped evidence pack in ONE tool call instead of multiple exploratory SQL queries.
Use \`intent: 'timeline'\` for chronological ordering, \`intent: 'update_check'\` for newest-first reversal checks, \`intent: 'summary'\` to include chronological session summaries, and \`expandContext: true\` to include ±1 turn context around the top 3 hits.
Follow up with \`query_memory\` only when you need custom SQL aggregation, exact full-turn reads, or a wider turn window.`;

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
      try {
        const res = await compileRecallEvidence(opts, input);

        return ok(
          res.text,
          `${res.hitCount} events, ${res.memoryCount} memories (${Math.round(res.elapsedMs)}ms)`,
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);

        return fail(`recall_evidence error: ${msg}`);
      }
    },
  });
}
