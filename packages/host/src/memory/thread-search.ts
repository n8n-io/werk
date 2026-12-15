import type {ThreadSearchHit} from '@n8n-loop/core';

import {isPgStorage} from '../data/pg/pg-storage';
import type {Storage} from '../data/storage';
import type {WorkspaceStore} from '../stores/workspace-store';

export interface SearchThreadsQuery {
  query?: string;
  project?: string;
  since?: string;
  until?: string;
  limit?: number;
  /** Explicit exact tool-output mode. The host supplies a live access check. */
  toolOutputAccess?: (id: string, revision?: string) => boolean;
  /** Optional caller ACL tags (e.g. `['org', 'team:coreex-staff']`). When provided with `threadVisibility`, restricts hits to permitted threads. */
  visibilities?: readonly string[];
  /** Optional resolver returning a thread's ACL tag (default `'org'`). */
  threadVisibility?: (threadId: string) => string | undefined;
}

/**
 * Searches past thread transcripts in Postgres/PGlite (`thread_messages.search_tsv`) plus thread titles,
 * joining hits with thread metadata (title, project name, updatedAt, turn) from `WorkspaceStore`.
 * Excludes the calling thread so results point to other conversations.
 */
export async function searchThreads(
  storage: Storage,
  store: WorkspaceStore,
  currentThreadId: string,
  input: SearchThreadsQuery,
): Promise<ThreadSearchHit[]> {
  const limit = Math.max(1, Math.min(input.limit ?? 12, 30));
  const sinceMs = parseIsoDate(input.since, 'start');
  const untilMs = parseIsoDate(input.until, 'end');
  const projectNeedle = input.project?.trim().toLowerCase();

  const projectNames = new Map(store.projects.map(p => [p.id, p.name]));
  const allowedVis = input.visibilities ? new Set(input.visibilities) : null;

  const candidates = store.threads.filter(t => {
    if (t.id === currentThreadId) return false;
    if (input.toolOutputAccess && !input.toolOutputAccess(t.id)) return false;
    if (sinceMs !== undefined && t.updatedAt < sinceMs) return false;
    if (untilMs !== undefined && t.updatedAt > untilMs) return false;

    if (allowedVis && input.threadVisibility) {
      const vis = input.threadVisibility(t.id) ?? 'org';
      if (!allowedVis.has(vis)) return false;
    }

    if (projectNeedle) {
      const name = (projectNames.get(t.projectId) ?? '').toLowerCase();

      if (
        t.projectId.toLowerCase() !== projectNeedle &&
        !name.includes(projectNeedle)
      ) {
        return false;
      }
    }

    return true;
  });

  if (candidates.length === 0) return [];

  const byId = new Map(candidates.map(t => [t.id, t]));
  const query = input.query?.trim() ?? '';

  const access = input.toolOutputAccess;

  if (access) {
    if (!isPgStorage(storage) || !input.query || query.length < 4) {
      throw new Error('Exact tool search unavailable');
    }

    const ids = candidates
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id))
      .map(t => t.id);

    const matches = await storage.threadLog.searchToolOutputs(
      input.query,
      ids,
      limit,
    );

    return matches.flatMap(({threadId, turn, version}) => {
      const thread = byId.get(threadId);
      if (!thread || !access(threadId, version)) return [];

      return [
        {
          threadId,
          turn,
          title: thread.title,
          updatedAt: formatDate(thread.updatedAt),
          snippet: '',
        },
      ];
    });
  }

  // Date/project browse without a text query: return most recent matching threads.
  if (!query) {
    return candidates
      .slice()
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit)
      .map(t => ({
        threadId: t.id,
        title: t.title,
        project: projectNames.get(t.projectId),
        updatedAt: formatDate(t.updatedAt),
        snippet: '',
      }));
  }

  const hits = new Map<
    string,
    {rank: number; snippet: string; turn?: number; updatedAt: number}
  >();

  if (storage.threadLog.search) {
    const rawHits = await storage.threadLog.search({
      query,
      threadIds: candidates.map(t => t.id),
      limit: Math.min(50, limit * 3),
    });

    for (const hit of rawHits) {
      const thread = byId.get(hit.threadId);
      if (!thread) continue;
      const prev = hits.get(thread.id);

      if (!prev || hit.rank > prev.rank) {
        hits.set(thread.id, {
          rank: hit.rank,
          snippet: hit.snippet,
          turn: hit.turn,
          updatedAt: thread.updatedAt,
        });
      }
    }
  }

  // Simple title match fallback so title-only queries still find threads.
  const lowerQuery = query.toLowerCase();

  for (const thread of candidates) {
    if (hits.has(thread.id)) continue;

    if (thread.title.toLowerCase().includes(lowerQuery)) {
      hits.set(thread.id, {
        rank: 0,
        snippet: `(matched title) ${thread.title}`,
        updatedAt: thread.updatedAt,
      });
    }
  }

  return [...hits.entries()]
    .sort((a, b) => b[1].rank - a[1].rank || b[1].updatedAt - a[1].updatedAt)
    .slice(0, limit)
    .map(([threadId, info]) => {
      const thread = byId.get(threadId)!;

      return {
        threadId: thread.id,
        title: thread.title,
        project: projectNames.get(thread.projectId),
        updatedAt: formatDate(thread.updatedAt),
        ...(info.turn !== undefined ? {turn: info.turn} : {}),
        snippet: info.snippet,
      };
    });
}

function parseIsoDate(
  value: string | undefined,
  edge: 'start' | 'end',
): number | undefined {
  if (!value?.trim()) return undefined;
  const raw = value.trim();
  // Date-only "YYYY-MM-DD": include the whole day when used as `until`.
  const iso =
    /^\d{4}-\d{2}-\d{2}$/.test(raw) && edge === 'end'
      ? `${raw}T23:59:59.999Z`
      : raw;

  const ms = Date.parse(iso);

  return Number.isNaN(ms) ? undefined : ms;
}

function formatDate(ms: number): string {
  try {
    return new Date(ms).toISOString().slice(0, 10);
  } catch {
    return '';
  }
}
