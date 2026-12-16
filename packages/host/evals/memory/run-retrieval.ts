import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {performance} from 'node:perf_hooks';

import {historyTool} from '@n8n-loop/core';
import type {MemoryScope} from '@n8n-loop/protocol';

import {openStorage} from '../../src/data/pg/open-storage';
import type {PgMemoryStore} from '../../src/data/pg/pg-memory-store';
import {searchThreads} from '../../src/memory/thread-search';
import type {WorkspaceStore} from '../../src/stores/workspace-store';
import {
  CORE_EXPERIENCE_CASES,
  type EvalCategory,
  type RetrievalEvalCase,
} from './cases/core-experience-cases';
import {CORE_EXPERIENCE_EXTREME_CASES} from './cases/core-experience-extreme-cases';
import {CORE_EXPERIENCE_HARD_CASES} from './cases/core-experience-hard-cases';
import {
  buildCoreExperienceCorpus,
  PROJECTS,
  type SeedThread,
} from './fixtures/core-experience';

interface CaseResult {
  id: string;
  category: EvalCategory;
  passed: boolean;
  threadRecallAt5: number | null;
  threadMrr: number | null;
  turnMatched: boolean | null;
  reversalOk: boolean | null;
  aclLeaked: boolean;
  latencyMs: number;
  notes: string[];
}

interface EvalReport {
  timestamp: string;
  corpus: {
    totalThreads: number;
    totalMessages: number;
    approxTokens: number;
    giantThreadTurns: number;
  };
  seedMs: number;
  summary: {
    totalCases: number;
    passedCases: number;
    passRate: number;
    avgRecallAt5: number;
    avgMrr: number;
    turnPointerAccuracy: number;
    reversalAccuracy: number;
    aclLeakCount: number;
    avgQueryLatencyMs: number;
    giantThreadListTurnsChars: number;
    giantThreadReadTurnChars: number;
  };
  byCategory: Record<string, {passed: number; total: number}>;
  cases: CaseResult[];
}

function parseFlag(argv: string[], name: string): string | undefined {
  const idx = argv.indexOf(name);

  return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
}

/** Minimal `WorkspaceStore` facade backed by the seeded corpus metadata. */
function makeFakeStore(threads: readonly SeedThread[]): WorkspaceStore {
  return {
    projects: PROJECTS.map(p => ({id: p.id, name: p.name})),
    threads: threads.map(t => ({
      id: t.id,
      projectId: t.projectId,
      title: t.title,
      updatedAt: t.updatedAt,
      visibility: t.acl,
    })),
  } as unknown as WorkspaceStore;
}

async function main() {
  const argv = process.argv.slice(2);
  const savePath = parseFlag(argv, '--save');
  const comparePath = parseFlag(argv, '--compare');
  const suite = parseFlag(argv, '--suite') ?? 'baseline';
  const large = suite === 'extreme' || argv.includes('--extreme');
  const extreme = large || suite === 'all';
  const noise = suite === 'baseline' ? '340' : '600';
  const noiseThreads = Number(
    parseFlag(argv, '--noise') ?? (large ? '4500' : noise),
  );

  const adversarial = suite !== 'baseline' || argv.includes('--adversarial');

  const cases: readonly RetrievalEvalCase[] =
    suite === 'extreme'
      ? CORE_EXPERIENCE_EXTREME_CASES
      : suite === 'hard'
        ? CORE_EXPERIENCE_HARD_CASES
        : suite === 'all'
          ? [
              ...CORE_EXPERIENCE_CASES,
              ...CORE_EXPERIENCE_HARD_CASES,
              ...CORE_EXPERIENCE_EXTREME_CASES,
            ]
          : CORE_EXPERIENCE_CASES;

  const corpus = buildCoreExperienceCorpus({
    noiseThreads,
    adversarial,
    extreme,
  });

  console.log(
    `Core Experience corpus [${suite}${extreme ? '+extreme' : adversarial ? '+adversarial' : ''}]: ${corpus.stats.totalThreads} threads, ${corpus.stats.totalMessages} messages, ~${corpus.stats.approxTokens.toLocaleString()} tokens (giant threads: ${corpus.stats.giantThreadTurns} turns)`,
  );

  const dir = mkdtempSync(join(tmpdir(), 'loop-org-mem-eval-'));

  try {
    const tSeedStart = performance.now();
    const {storage} = await openStorage(dir, true);
    const pgMem = storage.memories!(() => []) as PgMemoryStore;
    await pgMem.ensureMigrated();

    // Seed explicit memories
    const memIdBySeedId = new Map<string, string>();
    const allScopes: MemoryScope[] = [
      {kind: 'user'},
      ...PROJECTS.map(p => ({kind: 'repo' as const, remote: p.remote})),
      {kind: 'system', name: 'posthog'},
      {kind: 'system', name: 'hex'},
      {kind: 'system', name: 'notion'},
      {kind: 'system', name: 'slack'},
    ];

    for (const m of corpus.memories) {
      const created = await pgMem.apply(
        m.scope,
        {
          kind: 'add',
          fields: {
            topic: m.topic,
            text: m.text,
            details: m.details,
            confidence: m.confidence,
            visibility: m.acl,
            ...(m.pinned ? {pinned: true} : {}),
          },
        },
        m.origin === 'user' ? 'user' : `thread:${m.id}`,
        'seed',
        m.source,
        {origin: m.origin, confirmed: m.origin === 'user'},
      );

      if (created) memIdBySeedId.set(m.id, created.id);
    }

    // Bulk-seed threads via writeBatch in chunks of 40 for speed
    const CHUNK = 40;

    for (let i = 0; i < corpus.threads.length; i += CHUNK) {
      const batch = corpus.threads.slice(i, i + CHUNK).map(t => ({
        id: t.id,
        data: {events: [], history: t.history},
      }));

      if (storage.threadLog.writeBatch) {
        await storage.threadLog.writeBatch(batch);
      } else {
        for (const item of batch) {
          await storage.threadLog.write(item.id, item.data);
        }
      }
    }

    const seedMs = Math.round(performance.now() - tSeedStart);
    console.log(`Seeded embedded Postgres in ${seedMs}ms.\n`);

    const fullStore = makeFakeStore(corpus.threads);

    const results: CaseResult[] = [];

    for (const c of cases) {
      const t0 = performance.now();
      const callerAcls = c.callerAcls ? [...c.callerAcls] : ['org'];

      const threadHits = await searchThreads(
        storage,
        fullStore,
        't-eval-current',
        {
          query: c.query,
          project: c.project,
          since: c.since,
          until: c.until,
          limit: 12,
          visibilities: callerAcls,
        },
      );

      const memHits = await pgMem.find({
        scopes: allScopes,
        text: c.query,
        visibilities: callerAcls,
        limit: 10,
      });

      const latencyMs = performance.now() - t0;

      const top5Threads = threadHits.slice(0, 5);
      const top5ThreadIds = top5Threads.map(h => h.threadId);
      const allThreadIds = threadHits.map(h => h.threadId);
      const returnedMemSeedIds = new Set<string>();

      for (const [seedId, realId] of memIdBySeedId) {
        if (memHits.some(h => h.id === realId)) {
          returnedMemSeedIds.add(seedId);
        }
      }

      const notes: string[] = [];
      let threadRecallAt5: number | null = null;
      let threadMrr: number | null = null;
      let turnMatched: boolean | null = null;
      let reversalOk: boolean | null = null;
      let aclLeaked = false;
      let passed = true;

      // 1. Expected threads
      if (c.expectedThreadIds !== undefined) {
        if (c.expectedThreadIds.length === 0) {
          if (threadHits.length > 0) {
            passed = false;
            notes.push(
              `expected 0 hits, got ${threadHits.length} (top: ${top5ThreadIds[0]})`,
            );
          }
        } else {
          const found = c.expectedThreadIds.filter(id =>
            top5ThreadIds.includes(id),
          );

          threadRecallAt5 = found.length / c.expectedThreadIds.length;
          const firstRank = top5ThreadIds.findIndex(id =>
            c.expectedThreadIds!.includes(id),
          );

          threadMrr = firstRank >= 0 ? 1 / (firstRank + 1) : 0;

          if (threadRecallAt5 < 1) {
            passed = false;
            notes.push(
              `missing threads in top-5: ${c.expectedThreadIds.filter(id => !top5ThreadIds.includes(id)).join(', ')} (got: ${top5ThreadIds.join(', ') || 'none'})`,
            );
          }
        }
      }

      // 2. Exact turn pointer check (giant-thread needles)
      if (c.expectedTurn !== undefined) {
        const targetId = c.expectedThreadIds?.[0];
        const hit = threadHits.find(h => h.threadId === targetId);
        turnMatched = hit?.turn === c.expectedTurn;

        if (!turnMatched) {
          passed = false;
          notes.push(
            `expected turn ${c.expectedTurn}, got turn=${hit?.turn ?? 'undefined'}`,
          );
        }
      }

      // 3. Reversal / recency ordering check
      if (c.preferredOver) {
        const idxNew = allThreadIds.indexOf(c.preferredOver.newerThreadId);
        const idxOld = allThreadIds.indexOf(c.preferredOver.staleThreadId);
        reversalOk = idxNew >= 0 && (idxOld === -1 || idxNew < idxOld);

        if (!reversalOk) {
          passed = false;
          notes.push(
            `stale ${c.preferredOver.staleThreadId} (rank ${idxOld + 1}) outranked newer ${c.preferredOver.newerThreadId} (rank ${idxNew + 1})`,
          );
        }
      }

      // 4. Expected memories
      if (c.expectedMemoryIds?.length) {
        const missing = c.expectedMemoryIds.filter(
          id => !returnedMemSeedIds.has(id),
        );

        if (missing.length > 0) {
          passed = false;
          notes.push(`missing memories: ${missing.join(', ')}`);
        }
      }

      // 5. Forbidden IDs (ACL isolation)
      if (c.forbiddenIds?.length) {
        const leaked = c.forbiddenIds.filter(
          id => allThreadIds.includes(id) || returnedMemSeedIds.has(id),
        );

        if (leaked.length > 0) {
          aclLeaked = true;
          passed = false;
          notes.push(`ACL LEAK: ${leaked.join(', ')}`);
        }
      }

      results.push({
        id: c.id,
        category: c.category,
        passed,
        threadRecallAt5,
        threadMrr,
        turnMatched,
        reversalOk,
        aclLeaked,
        latencyMs: Math.round(latencyMs * 10) / 10,
        notes,
      });
    }

    // Giant-thread `read_history` stress check (uses windowed SQL turn reads when available)
    const hTool = historyTool(() => [], {
      readTurn: (otherId, turn) =>
        storage.threadLog.readTurnWindow
          ? storage.threadLog.readTurnWindow(otherId, turn)
          : Promise.resolve(null),
      listTurns: (otherId, offset, limit) =>
        storage.threadLog.listTurnSummaries
          ? storage.threadLog.listTurnSummaries(otherId, offset, limit)
          : Promise.resolve(null),
      loadFull: async otherId => {
        const data = await storage.threadLog.read(otherId);

        return data.history.length ? data.history : null;
      },
    });

    const listRes = await hTool.run(
      {thread_id: 't-giant-kno-914-soak'},
      {} as never,
    );

    const readTurnRes = await hTool.run(
      {thread_id: 't-giant-kno-914-soak', turn: 187},
      {} as never,
    );

    const byCategory: Record<string, {passed: number; total: number}> = {};

    for (const r of results) {
      const entry = (byCategory[r.category] ??= {passed: 0, total: 0});
      entry.total++;
      if (r.passed) entry.passed++;
    }

    const recalls = results
      .map(r => r.threadRecallAt5)
      .filter((v): v is number => v !== null);

    const mrrs = results
      .map(r => r.threadMrr)
      .filter((v): v is number => v !== null);

    const turns = results
      .map(r => r.turnMatched)
      .filter((v): v is boolean => v !== null);

    const reversals = results
      .map(r => r.reversalOk)
      .filter((v): v is boolean => v !== null);

    const avg = (arr: number[]) =>
      arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 1;

    const passedCases = results.filter(r => r.passed).length;

    const report: EvalReport = {
      timestamp: new Date().toISOString(),
      corpus: {
        totalThreads: corpus.stats.totalThreads,
        totalMessages: corpus.stats.totalMessages,
        approxTokens: corpus.stats.approxTokens,
        giantThreadTurns: corpus.stats.giantThreadTurns,
      },
      seedMs,
      summary: {
        totalCases: results.length,
        passedCases,
        passRate: Math.round((passedCases / results.length) * 1000) / 10,
        avgRecallAt5: Math.round(avg(recalls) * 1000) / 10,
        avgMrr: Math.round(avg(mrrs) * 1000) / 10,
        turnPointerAccuracy:
          Math.round(avg(turns.map(b => (b ? 1 : 0))) * 1000) / 10,
        reversalAccuracy:
          Math.round(avg(reversals.map(b => (b ? 1 : 0))) * 1000) / 10,
        aclLeakCount: results.filter(r => r.aclLeaked).length,
        avgQueryLatencyMs:
          Math.round(avg(results.map(r => r.latencyMs)) * 10) / 10,
        giantThreadListTurnsChars: listRes.output.length,
        giantThreadReadTurnChars: readTurnRes.output.length,
      },
      byCategory,
      cases: results,
    };

    printReport(report, comparePath);
    if (
      report.summary.aclLeakCount ||
      results.some(c => c.category === 'acl-isolation' && !c.passed)
    )
      process.exitCode = 1;

    if (savePath) {
      writeFileSync(savePath, JSON.stringify(report, null, 2));
      console.log(`\nSaved report to ${savePath}`);
    }

    await storage.close();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
}

function printReport(report: EvalReport, comparePath?: string) {
  const s = report.summary;
  console.log('=== Core Experience Org Memory Eval (Tier 1) ===');
  console.log(
    `Pass rate:            ${s.passedCases}/${s.totalCases} (${s.passRate}%)`,
  );

  console.log(`Recall@5:             ${s.avgRecallAt5}%`);
  console.log(`MRR@5:                ${s.avgMrr}%`);
  console.log(`Turn pointer acc:     ${s.turnPointerAccuracy}%`);
  console.log(`Reversal/recency acc: ${s.reversalAccuracy}%`);
  console.log(`ACL leaks:            ${s.aclLeakCount}`);
  console.log(`Avg query latency:    ${s.avgQueryLatencyMs}ms`);
  console.log(
    `Giant thread (220t):  listTurns=${s.giantThreadListTurnsChars.toLocaleString()} chars, readTurn(187)=${s.giantThreadReadTurnChars.toLocaleString()} chars`,
  );

  console.log('\nBy category:');

  for (const [cat, stat] of Object.entries(report.byCategory)) {
    console.log(`  ${cat.padEnd(22)} ${stat.passed}/${stat.total}`);
  }

  const failed = report.cases.filter(c => !c.passed);

  if (failed.length) {
    console.log('\nFailures:');

    for (const f of failed) {
      console.log(`  [FAIL] ${f.id} (${f.category}): ${f.notes.join(' | ')}`);
    }
  }

  if (comparePath) {
    const prev = JSON.parse(readFileSync(comparePath, 'utf8')) as EvalReport;
    const ps = prev.summary;

    const fmtDelta = (curr: number, old: number, unit = '%') => {
      const d = Math.round((curr - old) * 10) / 10;

      return `${d >= 0 ? '+' : ''}${d}${unit}`;
    };

    console.log(`\n=== Delta vs ${comparePath} ===`);
    console.log(
      `Pass rate:            ${ps.passRate}% -> ${s.passRate}% (${fmtDelta(s.passRate, ps.passRate)})`,
    );

    console.log(
      `Recall@5:             ${ps.avgRecallAt5}% -> ${s.avgRecallAt5}% (${fmtDelta(s.avgRecallAt5, ps.avgRecallAt5)})`,
    );

    console.log(
      `MRR@5:                ${ps.avgMrr}% -> ${s.avgMrr}% (${fmtDelta(s.avgMrr, ps.avgMrr)})`,
    );

    console.log(
      `Turn pointer acc:     ${ps.turnPointerAccuracy}% -> ${s.turnPointerAccuracy}% (${fmtDelta(s.turnPointerAccuracy, ps.turnPointerAccuracy)})`,
    );

    console.log(
      `Reversal/recency acc: ${ps.reversalAccuracy}% -> ${s.reversalAccuracy}% (${fmtDelta(s.reversalAccuracy, ps.reversalAccuracy)})`,
    );

    console.log(
      `Giant listTurns:      ${ps.giantThreadListTurnsChars.toLocaleString()} -> ${s.giantThreadListTurnsChars.toLocaleString()} chars`,
    );

    console.log(
      `Giant readTurn(187):  ${ps.giantThreadReadTurnChars.toLocaleString()} -> ${s.giantThreadReadTurnChars.toLocaleString()} chars`,
    );
  }
}

void main();
