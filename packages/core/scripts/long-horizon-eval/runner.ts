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

import {createAnthropic} from '@ai-sdk/anthropic';
import {createVertex} from '@ai-sdk/google-vertex';
import {createVertexAnthropic} from '@ai-sdk/google-vertex/anthropic';
import {createOpenAI} from '@ai-sdk/openai';
import type {SharedV4ProviderOptions} from '@ai-sdk/provider';
import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import type {LanguageModel} from 'ai';

import {LONG_HORIZON_CASES, type LongHorizonCase} from './cases.ts';

const PRICING: Record<
  string,
  {input: number; cacheRead: number; cacheWrite?: number; output: number}
> = {
  'gemini-4-neon': {input: 3.0, cacheRead: 0.15, output: 15.0},
  'gemini-4-hydrogen': {input: 1.5, cacheRead: 0.075, output: 7.5},
  'gemini-3.8-flash': {input: 0.3, cacheRead: 0.03, output: 2.5},
  'claude-opus-5-6': {
    input: 5.0,
    cacheRead: 0.5,
    cacheWrite: 6.25,
    output: 25.0,
  },
  'claude-sonnet-4-6': {
    input: 3.0,
    cacheRead: 0.3,
    cacheWrite: 3.75,
    output: 15.0,
  },
};

function computeCost(
  modelId: string,
  t: {input: number; cacheRead: number; cacheWrite?: number; output: number},
): number {
  const p = PRICING[modelId] ?? {input: 3.0, cacheRead: 0.15, output: 15.0};
  const cacheWrite = t.cacheWrite ?? 0;
  const uncachedInput = Math.max(0, t.input - t.cacheRead - cacheWrite);

  return (
    (uncachedInput * p.input +
      t.cacheRead * p.cacheRead +
      cacheWrite * (p.cacheWrite ?? p.input) +
      t.output * p.output) /
    1_000_000
  );
}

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
        if (!m?.[1] || m[2] === undefined) continue;
        let val = m[2].trim();

        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }

        if (!out[m[1]]) out[m[1]] = val;
      }
    } catch {
      // ignore missing
    }
  }

  return out;
}

function runCmd(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000,
): {ok: boolean; output: string} {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      timeout: timeoutMs,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 10 * 1024 * 1024,
    });

    return {ok: true, output: out};
  } catch (err: unknown) {
    const e = err as {stdout?: string; stderr?: string; message?: string};
    const combined =
      `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.trim();

    return {ok: false, output: combined.slice(-2000)};
  }
}

function setupWorkspaceNodeModules(repoRoot: string, wsDir: string): void {
  // Use pnpm's local store offline so node_modules is a real directory (not a symlink),
  // which pnpm v10 requires for its task state directory during `pnpm --filter ... typecheck`.
  const offline = runCmd(
    'pnpm',
    ['install', '--offline', '--frozen-lockfile', '--ignore-scripts'],
    wsDir,
    120_000,
  );

  if (offline.ok) return;

  // Fallback to symlinks if the offline store lacks a package from an older commit.
  const relDirs = [
    '.',
    'packages/protocol',
    'packages/sandbox',
    'packages/core',
    'packages/host',
    'apps/desktop',
    'apps/cli',
    'apps/server',
  ];

  for (const rel of relDirs) {
    const src = path.join(repoRoot, rel, 'node_modules');
    const dst = path.join(wsDir, rel, 'node_modules');

    if (existsSync(src) && !existsSync(dst)) {
      try {
        symlinkSync(src, dst);
      } catch {
        // ignore
      }
    }
  }
}

interface CheckResult {
  name: string;
  passed: boolean;
  detail: string;
}

interface CaseResult {
  caseId: string;
  title: string;
  prNumber: number;
  wallMs: number;
  mainTokens: {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
  };
  memoryTokens: {input: number; cacheRead: number; output: number};
  totalCostUsd: number;
  telemetry: {
    steps: number;
    toolCalls: number;
    runScriptCalls: number;
    runScriptErrors: number;
    failedEdits: number;
    spilledOutputs: number;
    contextResets: number;
    filesChanged: number;
  };
  grade: {
    score: number;
    passed: number;
    total: number;
    checks: CheckResult[];
  };
  error?: string;
}

async function runCase(
  def: LongHorizonCase,
  opts: {
    repoRoot: string;
    coreRoot: string;
    label: string;
    modelId: string;
    memoryModelId: string;
    effort: string;
    maxSteps?: number;
    contextLimit: number;
  },
): Promise<CaseResult> {
  const dotenv = loadDotEnvLocal(opts.repoRoot);
  const coreMod = await import(
    pathToFileURL(path.join(opts.coreRoot, 'packages/core/src/index.ts')).href
  );

  const harnessMod = await import(
    pathToFileURL(
      path.join(opts.coreRoot, 'packages/core/src/harness/tools.ts'),
    ).href
  );

  const registryMod = await import(
    pathToFileURL(
      path.join(
        opts.coreRoot,
        'packages/core/src/intelligence/models/harness/registry.ts',
      ),
    ).href
  );

  const {Session} = coreMod;
  const {harnessTools} = harnessMod;
  const {modelHarnessFor} = registryMod;

  const isClaude = opts.modelId.startsWith('claude-');
  const isOpenAi =
    opts.modelId.startsWith('gpt-') || opts.modelId.startsWith('o3');

  const vertex = createVertex({
    project: process.env.GOOGLE_CLOUD_PROJECT ?? '804240560056',
    location: process.env.GOOGLE_CLOUD_LOCATION ?? 'global',
  });

  const vertexAnthropic = createVertexAnthropic({
    project: process.env.VERTEX_ANTHROPIC_PROJECT ?? 'instance-ai-494613',
    location: process.env.GOOGLE_CLOUD_LOCATION ?? 'global',
  });

  let mainModel: LanguageModel;
  let fullModelId: string;
  let modelHarness: unknown;
  let providerOptions: SharedV4ProviderOptions;

  if (isOpenAi) {
    const apiKey = process.env.OPENAI_API_KEY ?? dotenv.OPENAI_API_KEY ?? '';
    mainModel = createOpenAI({apiKey})(opts.modelId);
    fullModelId = `openai/${opts.modelId}`;
    modelHarness = modelHarnessFor({
      adapter: 'openai',
      providerId: 'openai',
      modelId: opts.modelId,
    });

    providerOptions = {openai: {reasoningEffort: opts.effort}};
  } else if (isClaude) {
    const directKey = process.env.ANTHROPIC_API_KEY ?? dotenv.ANTHROPIC_API_KEY;
    mainModel = directKey
      ? createAnthropic({apiKey: directKey})(opts.modelId)
      : vertexAnthropic(opts.modelId);

    fullModelId = `anthropic/${opts.modelId}`;
    modelHarness = modelHarnessFor({
      adapter: 'anthropic',
      providerId: 'anthropic',
      modelId: opts.modelId,
    });

    providerOptions = {
      anthropic: {
        cacheControl: {type: 'ephemeral'},
        effort: opts.effort,
        thinking: {type: 'adaptive'},
      },
    };
  } else {
    mainModel = vertex(opts.modelId);
    fullModelId = `google-vertex/${opts.modelId}`;
    modelHarness = modelHarnessFor({
      adapter: 'google-vertex',
      providerId: 'google-vertex',
      modelId: opts.modelId,
    });

    providerOptions = {
      google: {
        thinkingConfig: {thinkingLevel: opts.effort, includeThoughts: true},
      },
    };
  }

  const memoryModel = opts.memoryModelId.startsWith('claude-')
    ? vertexAnthropic(opts.memoryModelId)
    : vertex(opts.memoryModelId);

  const memoryProviderOptions: SharedV4ProviderOptions =
    opts.memoryModelId.startsWith('claude-')
      ? {anthropic: {effort: 'low'}}
      : {google: {thinkingConfig: {thinkingBudget: 0, includeThoughts: false}}};

  const wsDir = mkdtempSync(
    path.join(tmpdir(), `werk-lh-${opts.label}-${def.id}-`),
  );

  rmSync(wsDir, {recursive: true, force: true});

  const mainTokens = {input: 0, cacheRead: 0, cacheWrite: 0, output: 0};
  const memoryTokens = {input: 0, cacheRead: 0, output: 0};
  const telemetry = {
    steps: 0,
    toolCalls: 0,
    runScriptCalls: 0,
    runScriptErrors: 0,
    failedEdits: 0,
    spilledOutputs: 0,
    contextResets: 0,
    filesChanged: 0,
  };

  const checks: CheckResult[] = [];
  const t0 = performance.now();
  let runError: string | undefined;

  try {
    execFileSync('git', ['worktree', 'add', '--detach', wsDir, def.parentSha], {
      cwd: opts.repoRoot,
      stdio: 'pipe',
    });

    setupWorkspaceNodeModules(opts.repoRoot, wsDir);

    const sandbox = new LocalSandbox({
      root: wsDir,
      allowNetwork: 'off',
    });

    const callTools = new Map<string, string>();
    const session = new Session({
      model: mainModel,
      modelId: fullModelId,
      modelHarness,
      providerOptions,
      sandbox,
      policy: 'yolo',
      contextWindow: opts.contextLimit,
      ...(opts.maxSteps !== undefined ? {maxSteps: opts.maxSteps} : {}),
      watchWorkspace: false,
      memory: {
        model: {
          model: memoryModel,
          providerOptions: memoryProviderOptions,
          contextWindow: 128_000,
        },
      },
      loadTools: async () =>
        harnessTools({
          skills: {
            projectDirs: [wsDir],
            home: wsDir,
            appDir: wsDir,
          },
        }),
      onMemory: (ev: {
        type: string;
        usage?: {
          inputTokens?: number;
          outputTokens?: number;
          cacheReadTokens?: number;
        };
      }) => {
        if (ev.type === 'memory.observed' && ev.usage) {
          memoryTokens.input += ev.usage.inputTokens ?? 0;
          memoryTokens.output += ev.usage.outputTokens ?? 0;
          memoryTokens.cacheRead += ev.usage.cacheReadTokens ?? 0;
        }
      },
      onEvent: (ev: CoreEvent) => {
        if (ev.type === 'context.updated') {
          telemetry.steps++;
          const s = ev.step;

          if (s) {
            mainTokens.input += s.inputTokens ?? 0;
            mainTokens.cacheRead += s.cacheReadTokens ?? 0;
            mainTokens.cacheWrite += s.cacheWriteTokens ?? 0;
            mainTokens.output += s.outputTokens ?? 0;
          }
        } else if (ev.type === 'memory.updated') {
          if (ev.phase === 'resumed') telemetry.contextResets++;
        } else if (ev.type === 'tool.started') {
          callTools.set(ev.callId, ev.tool);
        } else if (ev.type === 'tool.finished') {
          telemetry.toolCalls++;
          const toolName = callTools.get(ev.callId) ?? 'unknown';
          callTools.delete(ev.callId);
          const text =
            typeof ev.output === 'string'
              ? ev.output
              : JSON.stringify(ev.output ?? '');

          if (
            /All of it is saved at|The full output is \d+ characters|savedInState|state\._last/i.test(
              text,
            )
          ) {
            telemetry.spilledOutputs++;
          }

          if (toolName === 'run_script') {
            telemetry.runScriptCalls++;

            if (ev.isError || /Error:\s*run_script failed/i.test(text)) {
              telemetry.runScriptErrors++;
            }

            if (/"failedEdits":\s*\[\s*\{/.test(text)) {
              telemetry.failedEdits++;
            }
          }
        }
      },
    });

    await session.run(def.prompt);

    // Check 1: files changed
    const statusRes = runCmd('git', ['status', '--porcelain'], wsDir, 15_000);
    const changedLines = statusRes.output
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);

    telemetry.filesChanged = changedLines.length;
    checks.push({
      name: 'files-changed',
      passed: changedLines.length > 0,
      detail: `${changedLines.length} files modified/added`,
    });

    // Check 2: typecheck
    let tcOk = true;
    const tcDetails: string[] = [];

    for (const pkg of def.typecheckFilters) {
      const r = runCmd('pnpm', ['--filter', pkg, 'typecheck'], wsDir, 120_000);

      if (!r.ok) {
        tcOk = false;
        tcDetails.push(
          `${pkg}: FAIL (${r.output.split('\n').slice(-3).join(' | ').slice(0, 160)})`,
        );
      } else {
        tcDetails.push(`${pkg}: ok`);
      }
    }

    checks.push({
      name: 'typecheck',
      passed: tcOk,
      detail: tcDetails.join('; '),
    });

    // Check 3: existing regression tests
    let regOk = true;
    const regDetails: string[] = [];

    for (const t of def.existingTests) {
      const r = runCmd(
        'node',
        ['--import', 'tsx', '--test', ...t.files],
        path.join(wsDir, t.cwd),
        90_000,
      );

      if (!r.ok) {
        regOk = false;
        regDetails.push(`${t.cwd}/${t.files.join(',')}: FAIL`);
      } else {
        regDetails.push(`${t.cwd}/${t.files.join(',')}: ok`);
      }
    }

    checks.push({
      name: 'existing-tests',
      passed: regOk,
      detail: regDetails.join('; '),
    });

    // Check 4: PR acceptance tests (copied from targetSha)
    let prOk = true;
    const prDetails: string[] = [];

    for (const t of def.prTestFiles) {
      const content = execFileSync(
        'git',
        ['show', `${def.targetSha}:${t.file}`],
        {
          cwd: opts.repoRoot,
          encoding: 'utf8',
        },
      );

      const dest = path.join(wsDir, t.file);
      mkdirSync(path.dirname(dest), {recursive: true});
      writeFileSync(dest, content, 'utf8');

      const relToPkg = path.relative(path.join(wsDir, t.cwd), dest);
      const r = runCmd(
        'node',
        ['--import', 'tsx', '--test', relToPkg],
        path.join(wsDir, t.cwd),
        90_000,
      );

      const passMatch = r.output.match(/# pass (\d+)/);
      const failMatch = r.output.match(/# fail (\d+)/);
      const summary =
        passMatch || failMatch
          ? `pass=${passMatch?.[1] ?? '?'} fail=${failMatch?.[1] ?? '?'}`
          : r.ok
            ? 'ok'
            : r.output.split('\n').slice(-2).join(' | ').slice(0, 140);

      if (!r.ok) prOk = false;
      prDetails.push(`${path.basename(t.file)} (${summary})`);
    }

    checks.push({
      name: 'pr-tests',
      passed: prOk,
      detail: prDetails.join('; '),
    });
  } catch (err: unknown) {
    runError = err instanceof Error ? err.message : String(err);
  } finally {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', wsDir], {
        cwd: opts.repoRoot,
        stdio: 'pipe',
      });
    } catch {
      // ignore
    }

    try {
      rmSync(wsDir, {recursive: true, force: true});
    } catch {
      // ignore
    }
  }

  const passed = checks.filter(c => c.passed).length;
  const total = checks.length || 4;
  const totalCostUsd =
    computeCost(opts.modelId, mainTokens) +
    computeCost(opts.memoryModelId, memoryTokens);

  return {
    caseId: def.id,
    title: def.title,
    prNumber: def.prNumber,
    wallMs: Math.round(performance.now() - t0),
    mainTokens,
    memoryTokens,
    totalCostUsd,
    telemetry,
    grade: {
      score: Math.round((passed / total) * 100),
      passed,
      total,
      checks,
    },
    ...(runError ? {error: runError} : {}),
  };
}

function parseArgs(): Record<string, string> {
  const out: Record<string, string> = {};
  const argv = process.argv.slice(2);

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];

    if (a?.startsWith('--')) {
      const next = argv[i + 1];

      if (next !== undefined && !next.startsWith('--')) {
        out[a.slice(2)] = next;
        i++;
      } else {
        out[a.slice(2)] = 'true';
      }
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

  const modelId = args.model ?? 'gemini-4-neon';
  const memoryModelId = args['memory-model'] ?? 'gemini-3.8-flash';
  const effort = args.effort ?? 'medium';
  const label = args.label ?? 'run';
  const concurrency = Math.max(1, Number(args.concurrency ?? '2'));
  // Match production n8n Werk defaults: Session default maxSteps (200) and DEFAULT_CONTEXT_LIMIT (200k).
  const maxSteps = args['max-steps']
    ? Math.max(10, Number(args['max-steps']))
    : undefined;

  const contextLimit = Math.max(
    20_000,
    Number(args['context-limit'] ?? '200000'),
  );

  const filterIds = args.case
    ? args.case
        .split(',')
        .map(s => s.trim().toLowerCase())
        .filter(Boolean)
    : [];

  const cases = filterIds.length
    ? LONG_HORIZON_CASES.filter(c =>
        filterIds.some(f => c.id.toLowerCase().includes(f)),
      )
    : [...LONG_HORIZON_CASES];

  if (args.list === 'true') {
    for (const c of cases) {
      console.log(
        `${c.id} (PR #${c.prNumber}, parent ${c.parentSha.slice(0, 9)}) — ${c.title}`,
      );
    }

    return;
  }

  console.error(
    `[${label}] Running ${cases.length} long-horizon cases | core=${coreRoot} | model=${modelId} (${effort}) | maxSteps=${maxSteps ?? 'default(200)'} | ctxLimit=${contextLimit} | concurrency=${concurrency}`,
  );

  const results: CaseResult[] = Array.from<CaseResult>({length: cases.length});
  let nextIdx = 0;

  const worker = async () => {
    while (true) {
      const idx = nextIdx++;
      const def = cases[idx];
      if (!def) return;
      console.error(`[${label}] START ${def.id}`);
      const res = await runCase(def, {
        repoRoot,
        coreRoot,
        label,
        modelId,
        memoryModelId,
        effort,
        maxSteps,
        contextLimit,
      });

      results[idx] = res;
      console.error(
        `[${label}] DONE  ${def.id} | checks=${res.grade.passed}/${res.grade.total} (${res.grade.score}%) | rs=${res.telemetry.runScriptCalls} err=${res.telemetry.runScriptErrors} resets=${res.telemetry.contextResets} | $${res.totalCostUsd.toFixed(3)} | ${(res.wallMs / 1000).toFixed(1)}s`,
      );
    }
  };

  await Promise.all(
    Array.from({length: Math.min(concurrency, cases.length)}, () => worker()),
  );

  const report = {
    label,
    modelId,
    memoryModelId,
    effort,
    coreRoot,
    timestamp: new Date().toISOString(),
    cases: results,
  };

  if (args.save) {
    writeFileSync(args.save, JSON.stringify(report, null, 2), 'utf8');
    console.error(`[${label}] Saved report to ${args.save}`);
  }

  const totalPassed = results.reduce((s, r) => s + r.grade.passed, 0);
  const totalChecks = results.reduce((s, r) => s + r.grade.total, 0);
  const fullCases = results.filter(
    r => r.grade.passed === r.grade.total,
  ).length;

  const totalCost = results.reduce((s, r) => s + r.totalCostUsd, 0);
  const totalSec = results.reduce((s, r) => s + r.wallMs / 1000, 0);

  console.log(
    JSON.stringify(
      {
        label,
        casesPassed: `${fullCases}/${results.length}`,
        checksPassed: `${totalPassed}/${totalChecks}`,
        totalCostUsd: +totalCost.toFixed(4),
        totalWallSec: +totalSec.toFixed(1),
      },
      null,
      2,
    ),
  );
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
