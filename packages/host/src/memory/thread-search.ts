import type {ThreadSearchHit} from '@n8n-loop/core';

import type {Storage} from '../data/storage';
import type {WorkspaceStore} from '../stores/workspace-store';

// A host serves one account. Team access requires an explicit grant.
export const ACCOUNT_VISIBILITIES = ['private', 'org'] as const;

export function canReadThread(
  visibility: string | undefined,
  allowed: readonly string[] = ACCOUNT_VISIBILITIES,
): boolean {
  return allowed.includes(visibility ?? 'private');
}

export interface SearchThreadsQuery {
  query?: string;
  project?: string;
  since?: string;
  until?: string;
  limit?: number;
  /** Optional caller ACL tags (e.g. `['org', 'team:coreex-staff']`). When provided with `threadVisibility`, restricts hits to permitted threads. */
  visibilities?: readonly string[];
  /** Optional resolver for stores that keep the tags separately. */
  threadVisibility?: (threadId: string) => string | undefined;
}

/**
 * Searches past thread transcripts in Postgres (`thread_messages.search_tsv`) plus thread titles,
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

  const candidates = store.threads.filter(t => {
    if (t.id === currentThreadId) return false;
    if (sinceMs !== undefined && t.updatedAt < sinceMs) return false;
    if (untilMs !== undefined && t.updatedAt > untilMs) return false;

    if (
      !canReadThread(
        input.threadVisibility?.(t.id) ?? t.visibility,
        input.visibilities,
      )
    )
      return false;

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
      const revised = thread.memoryRevised;
      const withdrawn =
        revised &&
        (revised === true || !info.turn || revised.includes(info.turn));

      return {
        threadId: thread.id,
        title: thread.title,
        project: projectNames.get(thread.projectId),
        updatedAt: formatDate(thread.updatedAt),
        ...(info.turn !== undefined ? {turn: info.turn} : {}),
        snippet: withdrawn
          ? 'A memory from this thread changed or was removed. Check the current entry.'
          : info.snippet,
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
