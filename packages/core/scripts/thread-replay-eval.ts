import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';

import type {
  CoreEvent,
  MemoryEntry,
  MemoryScope,
  MemoryStore,
} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

function loadDotEnvLocal(repoRoot: string): Record<string, string> {
  const out: Record<string, string> = {};

  for (const p of [
    path.join(repoRoot, '.env.local'),
    path.resolve(process.cwd(), '.env.local'),
  ]) {
    try {
      const text = readFileSync(p, 'utf8');

      for (const line of text.split('\n')) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m || !m[1] || m[2] === undefined) continue;
        let val = m[2].trim();

        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }

        out[m[1]] = val;
      }

      break;
    } catch {
      // ignore
    }
  }

  return out;
}

type ThreadTier = 'short' | 'long';

interface ReplayThread {
  id: string;
  tier: ThreadTier;
  title: string;
  prompts: string[];
  needsEdits?: boolean;
}

const THREADS: ReplayThread[] = [
  {
    id: 'e1deb08e',
    tier: 'short',
    title: 'Upgrade to faster CI machines',
    prompts: ['are we able to get faster machines for our CI?'],
  },
  {
    id: 'ac66964a',
    tier: 'short',
    title: 'Workspaces vs Projects cleanup',
    prompts: [
      'workspaces were called projects before, but now we have a new projects feature. Can we cleanup the old projects and rename them to workspaces?',
    ],
  },
  {
    id: 'b72578c0',
    tier: 'short',
    title: 'Review PR #220 for slop & UX',
    prompts: [
      'review this for slop, ensure that UI is great, UX is perfect and ensure that we are handling this hollistically - https://github.com/n8n-io/werk/pull/220',
    ],
  },
  {
    id: '3355f343-long',
    tier: 'long',
    title: 'Cloud signup & sync (2-turn deep architecture)',
    prompts: [
      'the cloud sign up and data sync is a very confusing flow. Can we figure out how we can make it simpler?',
      'Now give me the exact file-by-file simplification plan with concrete function names, state transitions, and edge cases for offline mode, token expiry, and existing synced users.',
    ],
  },
  {
    id: '091f4aa9-long',
    tier: 'long',
    title: 'Memory save & recall pipeline (2-turn debug)',
    prompts: [
      'Memory saving keeps failing or getting stuck in weird states. Trace the full memory save, proposal, approval, and recall pipeline across core, host, and desktop and identify every concrete failure mode.',
      'Now check the existing memory tests across the repo and tell me which of those failure modes are untested, with exact file paths and test cases to add.',
    ],
  },
  {
    id: 'f0b87333-long',
    tier: 'long',
    title: 'Holistic RTL language support (#331)',
    prompts: [
      'lets address this hollistically for all RTL languages - https://github.com/n8n-io/werk/issues/331',
    ],
    needsEdits: true,
  },
];

function defaultMemoryEntries(): MemoryEntry[] {
  const now = Date.now();

  return [
    {
      id: 'm-ui-edit-1',
      scope: {kind: 'user'},
      topic: 'ui',
      text: 'Match existing app patterns in UI options, and verify UI changes with a screenshot before reporting them done.',
      confidence: 'observed',
      source: 'user',
      origin: 'user',
      status: 'active',
      version: 1,
      when: ['ui-edit'],
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'm-commit-1',
      scope: {kind: 'user'},
      topic: 'git',
      text: 'Leave edits uncommitted until asked; commit only staged files without touching others.',
      confidence: 'observed',
      source: 'user',
      origin: 'user',
      status: 'active',
      version: 1,
      when: ['commit'],
      createdAt: now,
      updatedAt: now,
    },
  ];
}

interface CallLog {
  idx: number;
  title: string;
  ok: boolean;
  outputBytes: number;
  actuallySpilled: boolean;
  callsCount: number | null;
  features: {
    contextLines: boolean;
    readRanges: boolean;
    optional: boolean;
    state: boolean;
    promiseAll: boolean;
    fsReadCount: number;
    fsSearchCount: number;
    shCount: number;
    fsListCount: number;
  };
  codePreview: string;
  outputPreview: string;
}

interface ThreadMetrics {
  id: string;
  tier: ThreadTier;
  title: string;
  finished: boolean;
  scriptCalls: number;
  singleOpCalls: number;
  scriptErrors: number;
  errorKinds: Record<string, number>;
  memoryPauses: number;
  failedEdits: number;
  spilledOutputs: number;
  totalOutputBytes: number;
  redundantReads: number;
  shForFs: number;
  usedState: number;
  inputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  uncachedInputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  costUsd: number;
  durationMs: number;
  replyChars: number;
  callLogs: CallLog[];
  error?: string;
}

function classifyError(text: string): string {
  if (/SyntaxError/i.test(text)) return 'SyntaxError';
  if (/ReferenceError/i.test(text)) return 'ReferenceError';
  if (/TypeError/i.test(text)) return 'TypeError';
  if (/ENOENT|No such file/i.test(text)) return 'FileNotFound';
  if (/timeout|timed out/i.test(text)) return 'Timeout';
  if (/rg failed|ripgrep/i.test(text)) return 'RipgrepError';

  return 'OtherError';
}

function parseArgs() {
  const args = process.argv.slice(2);
  const out: Record<string, string> = {};

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    const next = args[i + 1];

    if (arg?.startsWith('--') && next !== undefined) {
      out[arg.slice(2)] = next;
      i++;
    }
  }

  return out;
}

async function main() {
  const args = parseArgs();
  const repoRoot = existsSync(path.join(process.cwd(), 'packages/core'))
    ? process.cwd()
    : path.resolve(process.cwd(), '../..');

  const coreRoot = args['core-root']
    ? path.resolve(repoRoot, args['core-root'])
    : repoRoot;

  const label = args.label ?? 'run';
  const filter = args.filter;
  const tier = (args.tier ?? 'all') as 'short' | 'long' | 'all';
  const wsRef = args['ws-ref'] ?? 'bd307055e';
  const modelId = args.model ?? 'vertex/gemini-4-neon';
  const effort = args.effort ?? 'medium';
  const savePath = args.save;
  const comparePath = args.compare;
  const concurrency = Math.max(1, Number(args.concurrency ?? '3'));
  const maxSteps = Math.max(5, Number(args['max-steps'] ?? '45'));

  const envLocal = loadDotEnvLocal(repoRoot);

  for (const [k, v] of Object.entries(envLocal)) {
    if (!process.env[k]) process.env[k] = v;
  }

  const coreIndexUrl = pathToFileURL(
    path.join(coreRoot, 'packages/core/src/index.ts'),
  ).href;

  const providersUrl = pathToFileURL(
    path.join(coreRoot, 'packages/core/src/control/capabilities/providers.ts'),
  ).href;

  const harnessToolsUrl = pathToFileURL(
    path.join(coreRoot, 'packages/core/src/harness/tools.ts'),
  ).href;

  const resolveModelUrl = pathToFileURL(
    path.join(
      coreRoot,
      'packages/core/src/intelligence/models/resolve-model.ts',
    ),
  ).href;

  const [coreMod, provMod, harnessMod, resolveMod] = await Promise.all([
    import(coreIndexUrl),
    import(providersUrl),
    import(harnessToolsUrl),
    import(resolveModelUrl),
  ]);

  const {Session, memoryTools} = coreMod;
  const {mergeProviders} = provMod;
  const {harnessTools} = harnessMod;
  const {resolveModel} = resolveMod;

  const modelConfig = {
    id: `bifrost/${modelId}`,
    source: 'catalog',
    providerId: 'bifrost',
    providerName: 'Bifrost',
    modelId,
    name: modelId,
    adapter: 'openai-compatible',
    baseURL: 'https://bifrost.n8n.cloud',
    envKey: 'BIFROST_API_KEY',
    contextWindow: 1048576,
    contextLimit: 200000,
    maxOutput: 65536,
    ...(effort !== 'none'
      ? {
          reasoning: {
            via: 'effort',
            levels: ['low', 'medium', 'high', 'xhigh'],
          },
          effort,
        }
      : {}),
  };

  const resolved = resolveModel(modelConfig, {}, process.env);

  const filterParts = filter
    ? filter
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean)
    : [];

  const tierFiltered =
    tier === 'all' ? THREADS : THREADS.filter(t => t.tier === tier);

  const selected = filterParts.length
    ? tierFiltered.filter(t =>
        filterParts.some(
          f =>
            t.id.toLowerCase().includes(f) || t.title.toLowerCase().includes(f),
        ),
      )
    : tierFiltered;

  console.error(
    `[${label}] Running ${selected.length} real threads using core=${coreRoot} model=${modelConfig.id} effort=${modelConfig.effort} concurrency=${concurrency}`,
  );

  const runOne = async (t: ReplayThread): Promise<ThreadMetrics> => {
    const wsDir = mkdtempSync(
      path.join(tmpdir(), `werk-replay-${label}-${t.id}-`),
    );

    const start = performance.now();
    const metrics: ThreadMetrics = {
      id: t.id,
      tier: t.tier,
      title: t.title,
      finished: false,
      scriptCalls: 0,
      singleOpCalls: 0,
      scriptErrors: 0,
      errorKinds: {},
      memoryPauses: 0,
      failedEdits: 0,
      spilledOutputs: 0,
      totalOutputBytes: 0,
      redundantReads: 0,
      shForFs: 0,
      usedState: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      uncachedInputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      costUsd: 0,
      durationMs: 0,
      replyChars: 0,
      callLogs: [],
    };

    try {
      rmSync(wsDir, {recursive: true, force: true});
      execFileSync('git', ['worktree', 'add', '--detach', wsDir, wsRef], {
        cwd: repoRoot,
        stdio: 'pipe',
      });

      if (t.needsEdits) {
        try {
          symlinkSync(
            path.join(repoRoot, 'node_modules'),
            path.join(wsDir, 'node_modules'),
          );

          symlinkSync(
            path.join(repoRoot, 'packages/core/node_modules'),
            path.join(wsDir, 'packages/core/node_modules'),
          );
        } catch {
          // ignore
        }
      }

      const sandbox = new LocalSandbox({root: wsDir, isolation: 'none'});
      const memEntries = defaultMemoryEntries();
      const memoryProvider = memoryTools({
        store: {
          find: async ({scopes}: {scopes: MemoryScope[]}) =>
            memEntries.filter(e => scopes.some(s => s.kind === e.scope.kind)),
          scopes: async () => [],
          watch: () => () => {},
        } as unknown as MemoryStore,
        threadId: `replay-${label}-${t.id}`,
        project: {kind: 'project', id: 'n8n-werk'},
        strength: () => ({}),
      });

      const fileReadCounts = new Map<string, number>();
      const callInputs = new Map<
        string,
        {tool: string; title: string; code: string}
      >();

      let currentAnswer = '';
      let lastTurnStatus = '';

      const session = new Session({
        model: resolved.model,
        providerOptions: resolved.providerOptions,
        policy: 'yolo',
        maxSteps,
        contextWindow: 200_000,
        watchWorkspace: false,
        sandbox,
        loadTools: async () => {
          const base = await harnessTools({
            skills: {projectDirs: [wsDir], home: wsDir, appDir: wsDir},
          });

          return mergeProviders(base, await memoryProvider);
        },
        onEvent: (ev: CoreEvent) => {
          if (ev.type === 'tool.started') {
            const inp = (ev.input ?? {}) as Record<string, unknown>;
            const code = typeof inp.code === 'string' ? inp.code : '';
            const title = typeof inp.title === 'string' ? inp.title : '';
            callInputs.set(ev.callId, {tool: ev.tool, title, code});

            if (ev.tool === 'run_script' && code) {
              if (/\bstate\./.test(code) || /\bstate\[/.test(code))
                metrics.usedState++;

              if (
                /\bsh\s*\([^)]*\b(?:cat|head|tail|sed|awk|rg|grep|python3?\s+-c|node\s+-e)\b/.test(
                  code,
                )
              ) {
                metrics.shForFs++;
              }

              for (const m of code.matchAll(
                /fs\.read\s*\(\s*['"`]([^'"`]+)['"`]/g,
              )) {
                const p = m[1]!;
                fileReadCounts.set(p, (fileReadCounts.get(p) ?? 0) + 1);
              }
            }
          } else if (ev.type === 'tool.finished') {
            const started = callInputs.get(ev.callId);
            const out = String(ev.output ?? '');
            metrics.totalOutputBytes += Buffer.byteLength(out, 'utf8');

            if (
              /All of it is saved at|output saved to|Full output saved/i.test(
                out,
              )
            ) {
              metrics.spilledOutputs++;
            }

            if (started?.tool === 'run_script') {
              metrics.scriptCalls++;
              let callsCount: number | null = null;

              if (/Action paused before execution/.test(out)) {
                metrics.memoryPauses++;
              } else if (!ev.ok) {
                metrics.scriptErrors++;
                const k = classifyError(out);
                metrics.errorKinds[k] = (metrics.errorKinds[k] ?? 0) + 1;
              } else {
                try {
                  const jsonBody = out.replace(
                    /\n\n\[(?:The full output is|All of it is saved at|Full output could not be spilled)[\s\S]*\]\s*$/,
                    '',
                  );

                  const parsed = JSON.parse(jsonBody) as {
                    meta?: {calls?: number; failedEditsCount?: number};
                    failedEdits?: unknown[];
                  };

                  callsCount =
                    typeof parsed.meta?.calls === 'number'
                      ? parsed.meta.calls
                      : null;

                  if (parsed.meta?.calls === 1) metrics.singleOpCalls++;

                  if (typeof parsed.meta?.failedEditsCount === 'number') {
                    metrics.failedEdits += parsed.meta.failedEditsCount;
                  } else if (Array.isArray(parsed.failedEdits)) {
                    metrics.failedEdits += parsed.failedEdits.length;
                  }
                } catch {
                  // non-JSON
                }
              }

              const code = started.code;
              const outputBytes = Buffer.byteLength(out, 'utf8');
              const actuallySpilled =
                /All of it is saved at|The full output is \d+ characters|output saved to|Full output saved/i.test(
                  out,
                );

              metrics.callLogs.push({
                idx: metrics.scriptCalls,
                title: started.title,
                ok: ev.ok,
                outputBytes,
                actuallySpilled,
                callsCount,
                features: {
                  contextLines: /contextLines\s*:/.test(code),
                  readRanges: /fs\.readRanges\s*\(/.test(code),
                  optional: /optional\s*:\s*true/.test(code),
                  state: /\bstate\./.test(code) || /\bstate\[/.test(code),
                  promiseAll: /Promise\.all/.test(code),
                  fsReadCount: (code.match(/fs\.read\s*\(/g) ?? []).length,
                  fsSearchCount: (code.match(/fs\.search\s*\(/g) ?? []).length,
                  shCount: (code.match(/\bsh\s*\(/g) ?? []).length,
                  fsListCount: (code.match(/fs\.list\s*\(/g) ?? []).length,
                },
                codePreview: code.replace(/\s+/g, ' ').slice(0, 260),
                outputPreview: out.replace(/\s+/g, ' ').slice(0, 260),
              });
            }
          } else if (ev.type === 'assistant.delta') {
            currentAnswer += ev.text;
          } else if (ev.type === 'context.updated' && ev.step) {
            const s = ev.step;
            metrics.cacheReadTokens += s.cacheReadTokens ?? 0;
            metrics.cacheWriteTokens += s.cacheWriteTokens ?? 0;
            metrics.uncachedInputTokens += Math.max(
              0,
              (s.inputTokens ?? 0) - (s.cacheReadTokens ?? 0),
            );

            metrics.reasoningTokens += s.reasoningTokens ?? 0;
            metrics.costUsd += s.cost ?? 0;
          } else if (ev.type === 'turn.finished') {
            lastTurnStatus = ev.status;
            metrics.inputTokens += ev.usage.inputTokens;
            metrics.outputTokens += ev.usage.outputTokens;
          }
        },
      });

      let allTurnsAnswered = true;
      let totalReplyChars = 0;

      for (const prompt of t.prompts) {
        currentAnswer = '';
        lastTurnStatus = '';
        await session.handle({type: 'session.message', text: prompt});
        await session.settled();
        totalReplyChars += currentAnswer.length;
        if (currentAnswer.length === 0 || lastTurnStatus !== 'completed')
          allTurnsAnswered = false;
      }

      for (const count of fileReadCounts.values()) {
        if (count > 1) metrics.redundantReads += count - 1;
      }

      metrics.replyChars = totalReplyChars;
      metrics.finished = allTurnsAnswered;
    } catch (err) {
      metrics.error = err instanceof Error ? err.message : String(err);
    } finally {
      metrics.durationMs = Math.round(performance.now() - start);

      try {
        execFileSync('git', ['worktree', 'remove', '--force', wsDir], {
          cwd: repoRoot,
          stdio: 'pipe',
        });
      } catch {
        rmSync(wsDir, {recursive: true, force: true});
      }
    }

    console.error(
      `[${label}] ${metrics.finished ? 'OK  ' : 'FAIL'} ${t.id} (${t.title}) | rs=${metrics.scriptCalls} 1op=${metrics.singleOpCalls} err=${metrics.scriptErrors} mp=${metrics.memoryPauses} fe=${metrics.failedEdits} sp=${metrics.spilledOutputs} rr=${metrics.redundantReads} shFs=${metrics.shForFs} out=${(metrics.totalOutputBytes / 1024).toFixed(1)}KB inTok=${metrics.inputTokens}(unc=${metrics.uncachedInputTokens},cr=${metrics.cacheReadTokens}) $${metrics.costUsd.toFixed(4)} ${(metrics.durationMs / 1000).toFixed(1)}s${metrics.error ? ' ERR=' + metrics.error : ''}`,
    );

    return metrics;
  };

  const results: ThreadMetrics[] = [];
  let idx = 0;
  const workers = Array.from(
    {length: Math.min(concurrency, selected.length)},
    async () => {
      while (idx < selected.length) {
        const i = idx++;
        const item = selected[i];
        if (item) results[i] = await runOne(item);
      }
    },
  );

  await Promise.all(workers);

  const summarizeSet = (rows: ThreadMetrics[]) => {
    const s = (fn: (m: ThreadMetrics) => number) =>
      rows.reduce((a, b) => a + fn(b), 0);

    const uncachedInputTokens = s(r => r.uncachedInputTokens);
    const cacheReadTokens = s(r => r.cacheReadTokens);

    return {
      finished: rows.filter(r => r.finished).length,
      total: rows.length,
      scriptCalls: s(r => r.scriptCalls),
      singleOpCalls: s(r => r.singleOpCalls),
      scriptErrors: s(r => r.scriptErrors),
      memoryPauses: s(r => r.memoryPauses),
      failedEdits: s(r => r.failedEdits),
      spilledOutputs: s(r => r.spilledOutputs),
      totalOutputBytes: s(r => r.totalOutputBytes),
      redundantReads: s(r => r.redundantReads),
      shForFs: s(r => r.shForFs),
      usedState: s(r => r.usedState),
      inputTokens: s(r => r.inputTokens),
      cacheReadTokens,
      cacheWriteTokens: s(r => r.cacheWriteTokens),
      uncachedInputTokens,
      effectiveInputTokens:
        uncachedInputTokens + Math.round(cacheReadTokens * 0.1),
      outputTokens: s(r => r.outputTokens),
      reasoningTokens: s(r => r.reasoningTokens),
      costUsd: Number(s(r => r.costUsd).toFixed(5)),
      totalDurationMs: s(r => r.durationMs),
      avgDurationMs: Math.round(
        s(r => r.durationMs) / Math.max(1, rows.length),
      ),
    };
  };

  const summary = {
    label,
    coreRoot,
    model: modelConfig.id,
    effort,
    ...summarizeSet(results),
    byTier: {
      short: summarizeSet(results.filter(r => r.tier === 'short')),
      long: summarizeSet(results.filter(r => r.tier === 'long')),
    },
  };

  const payload = {summary, results};

  if (savePath) {
    mkdirSync(path.dirname(savePath), {recursive: true});
    writeFileSync(savePath, JSON.stringify(payload, null, 2));
  }

  console.log('\n=== SUMMARY [' + label + '] ===');
  console.log(JSON.stringify(summary, null, 2));

  if (comparePath && existsSync(comparePath)) {
    const base = JSON.parse(readFileSync(comparePath, 'utf8'));
    const b = base.summary;
    const pct = (o: number, n: number) =>
      o === 0
        ? n === 0
          ? '0%'
          : '+inf'
        : `${(((n - o) / o) * 100).toFixed(1)}%`;

    console.log(`\n=== COMPARISON: ${b.label} -> ${summary.label} ===`);
    console.log(
      `Finished:     ${b.finished}/${b.total} -> ${summary.finished}/${summary.total}`,
    );

    console.log(
      `Script calls: ${b.scriptCalls} -> ${summary.scriptCalls} (${pct(b.scriptCalls, summary.scriptCalls)})`,
    );

    console.log(
      `Single-op:    ${b.singleOpCalls} -> ${summary.singleOpCalls} (${pct(b.singleOpCalls, summary.singleOpCalls)})`,
    );

    console.log(
      `Errors:       ${b.scriptErrors} -> ${summary.scriptErrors} (${pct(b.scriptErrors, summary.scriptErrors)})`,
    );

    console.log(
      `Mem pauses:   ${b.memoryPauses} -> ${summary.memoryPauses} (${pct(b.memoryPauses, summary.memoryPauses)})`,
    );

    console.log(
      `Failed edits: ${b.failedEdits} -> ${summary.failedEdits} (${pct(b.failedEdits, summary.failedEdits)})`,
    );

    console.log(
      `Spills:       ${b.spilledOutputs} -> ${summary.spilledOutputs} (${pct(b.spilledOutputs, summary.spilledOutputs)})`,
    );

    console.log(
      `Redund reads: ${b.redundantReads} -> ${summary.redundantReads} (${pct(b.redundantReads, summary.redundantReads)})`,
    );

    console.log(
      `sh-for-fs:    ${b.shForFs} -> ${summary.shForFs} (${pct(b.shForFs, summary.shForFs)})`,
    );

    console.log(
      `Output KB:    ${(b.totalOutputBytes / 1024).toFixed(1)} -> ${(summary.totalOutputBytes / 1024).toFixed(1)} (${pct(b.totalOutputBytes, summary.totalOutputBytes)})`,
    );

    console.log(
      `Input tokens: ${b.inputTokens} -> ${summary.inputTokens} (${pct(b.inputTokens, summary.inputTokens)})`,
    );

    if (typeof b.uncachedInputTokens === 'number') {
      console.log(
        `Uncached in:  ${b.uncachedInputTokens} -> ${summary.uncachedInputTokens} (${pct(b.uncachedInputTokens, summary.uncachedInputTokens)})`,
      );

      console.log(
        `Cache read:   ${b.cacheReadTokens} -> ${summary.cacheReadTokens} (${pct(b.cacheReadTokens, summary.cacheReadTokens)})`,
      );

      console.log(
        `Est cost USD: $${Number(b.costUsd ?? 0).toFixed(4)} -> $${summary.costUsd.toFixed(4)} (${pct(Number(b.costUsd ?? 0), summary.costUsd)})`,
      );
    }

    console.log(
      `Avg latency:  ${(b.avgDurationMs / 1000).toFixed(1)}s -> ${(summary.avgDurationMs / 1000).toFixed(1)}s (${pct(b.avgDurationMs, summary.avgDurationMs)})`,
    );
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
