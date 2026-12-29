import {execFile as execFileCb} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

import {createAnthropic} from '@ai-sdk/anthropic';
import {createVertex} from '@ai-sdk/google-vertex';
import {createVertexAnthropic} from '@ai-sdk/google-vertex/anthropic';
import {createOpenAI} from '@ai-sdk/openai';
import type {SharedV4ProviderOptions} from '@ai-sdk/provider';
import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import type {LanguageModel} from 'ai';

import {LONG_HORIZON_CASES, type LongHorizonCase} from './cases.ts';

const execFile = promisify(execFileCb);

const EXPECTED_CHECKS = [
  'files-changed',
  'typecheck',
  'existing-tests',
  'pr-tests',
] as const;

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
  'gpt-5': {input: 1.25, cacheRead: 0.125, output: 10.0},
  'gpt-4o': {input: 2.5, cacheRead: 1.25, output: 10.0},
  o3: {input: 2.0, cacheRead: 0.5, output: 8.0},
  'o4-mini': {input: 1.1, cacheRead: 0.275, output: 4.4},
};

function computeCost(
  modelId: string,
  t: {input: number; cacheRead: number; cacheWrite?: number; output: number},
): number | null {
  const p = PRICING[modelId];
  if (!p) return null;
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

async function runHostCmd(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs = 120_000,
): Promise<{ok: boolean; output: string}> {
  try {
    const {stdout, stderr} = await execFile(cmd, args, {
      cwd,
      timeout: timeoutMs,
      encoding: 'utf8',
      maxBuffer: 25 * 1024 * 1024,
    });

    return {ok: true, output: `${stdout}${stderr}`};
  } catch (err: unknown) {
    const e = err as {stdout?: string; stderr?: string; message?: string};
    const combined =
      `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`.trim();

    return {ok: false, output: combined.slice(-2000)};
  }
}

async function runSandboxedCmd(
  sandbox: LocalSandbox,
  command: string,
  cwd: string,
  timeoutMs = 120_000,
): Promise<{ok: boolean; output: string}> {
  const res = await sandbox.exec(command, {cwd, timeoutMs});
  const output = (res.output ?? '').trim();

  return {
    ok: res.exitCode === 0 && !res.timedOut,
    output: output.slice(-2000),
  };
}

/**
 * Exports ONLY the parent commit snapshot into a brand-new standalone git repo so the
 * agent has zero access to the host repository's git objects, refs, or reference targetSha.
 */
async function createIsolatedSnapshotWorkspace(
  repoRoot: string,
  wsDir: string,
  parentSha: string,
): Promise<void> {
  mkdirSync(wsDir, {recursive: true});
  const tarPath = path.join(wsDir, '.parent-snapshot.tar');

  const arch = await runHostCmd(
    'git',
    ['archive', '--format=tar', `-o`, tarPath, parentSha],
    repoRoot,
    60_000,
  );

  if (!arch.ok) {
    throw new Error(`git archive failed for ${parentSha}: ${arch.output}`);
  }

  const untar = await runHostCmd(
    'tar',
    ['-xf', tarPath, '-C', wsDir],
    wsDir,
    60_000,
  );

  rmSync(tarPath, {force: true});

  if (!untar.ok) {
    throw new Error(`tar extract failed for ${parentSha}: ${untar.output}`);
  }

  // Install workspace node_modules offline from pnpm's local store before creating the git baseline.
  const offline = await runHostCmd(
    'pnpm',
    ['install', '--offline', '--frozen-lockfile', '--ignore-scripts'],
    wsDir,
    180_000,
  );

  if (!offline.ok) {
    throw new Error(
      `Offline pnpm install failed in ${wsDir}: ${offline.output}`,
    );
  }

  // Initialize a clean standalone git repo containing only the parent snapshot.
  const gitInit = await runHostCmd(
    'git',
    ['init', '-b', 'main'],
    wsDir,
    15_000,
  );

  if (!gitInit.ok) throw new Error(`git init failed: ${gitInit.output}`);

  await runHostCmd(
    'git',
    ['config', 'user.email', 'eval@werk.local'],
    wsDir,
    15_000,
  );

  await runHostCmd('git', ['config', 'user.name', 'Werk Eval'], wsDir, 15_000);
  await runHostCmd('git', ['add', '-A'], wsDir, 30_000);
  const commit = await runHostCmd(
    'git',
    ['commit', '--no-verify', '-m', 'parent snapshot'],
    wsDir,
    30_000,
  );

  if (!commit.ok) throw new Error(`git commit failed: ${commit.output}`);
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
  invalid?: boolean;
  wallMs: number;
  mainTokens: {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
  };
  memoryTokens: {input: number; cacheRead: number; output: number};
  totalCostUsd: number | null;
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

function finalizeChecks(
  checks: CheckResult[],
  runError?: string,
): {score: number; passed: number; total: number; checks: CheckResult[]} {
  const byName = new Map(checks.map(c => [c.name, c]));
  const complete: CheckResult[] = EXPECTED_CHECKS.map(name => {
    const existing = byName.get(name);
    if (existing) return existing;

    return {
      name,
      passed: false,
      detail: runError ? `skipped: ${runError}` : 'not run',
    };
  });

  const passed = complete.filter(c => c.passed).length;

  return {
    score: Math.round((passed / EXPECTED_CHECKS.length) * 100),
    passed,
    total: EXPECTED_CHECKS.length,
    checks: complete,
  };
}

async function createEvalSandbox(
  wsDir: string,
  allowUnsandboxed: boolean,
): Promise<LocalSandbox> {
  const candidate = new LocalSandbox({
    root: wsDir,
    allowNetwork: 'off',
    isolation: process.platform === 'linux' ? 'bubblewrap' : 'auto',
  });

  let isolated = false;

  if (candidate.canEscalate) {
    try {
      const probe = await candidate.exec('echo sandbox-probe', {
        cwd: wsDir,
        timeoutMs: 5_000,
      });

      isolated = probe.exitCode === 0 && !probe.timedOut;
    } catch {
      isolated = false;
    }
  }

  if (!isolated) {
    if (!allowUnsandboxed) {
      throw new Error(
        `OS sandbox isolation is unavailable or failed to start on ${process.platform}. Re-run with --allow-unsandboxed only if you accept running model-generated commands on the host.`,
      );
    }

    return new LocalSandbox({
      root: wsDir,
      allowNetwork: 'off',
      isolation: 'none',
    });
  }

  // Keep candidate.canEscalate === true so LocalSandbox.exec keeps OS isolation enabled,
  // while forcing unsandboxed: false so policy: 'yolo' can never promote commands to the host.
  const origExec = candidate.exec.bind(candidate);
  candidate.exec = (command, execOpts = {}) =>
    origExec(command, {...execOpts, unsandboxed: false});

  return candidate;
}

async function gradeWorkspace(
  def: LongHorizonCase,
  repoRoot: string,
  wsDir: string,
  sandbox: LocalSandbox,
  checks: CheckResult[],
): Promise<number> {
  // Check 1: files changed
  const statusRes = await runSandboxedCmd(
    sandbox,
    'git status --porcelain',
    wsDir,
    15_000,
  );

  const changedLines = statusRes.output
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);

  checks.push({
    name: 'files-changed',
    passed: changedLines.length > 0,
    detail: `${changedLines.length} files modified/added`,
  });

  // Check 2: typecheck (executed inside the sandbox)
  let tcOk = true;
  const tcDetails: string[] = [];

  for (const pkg of def.typecheckFilters) {
    const r = await runSandboxedCmd(
      sandbox,
      `pnpm --filter ${pkg} typecheck`,
      wsDir,
      120_000,
    );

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

  // Check 3: existing regression tests (executed inside the sandbox)
  let regOk = true;
  const regDetails: string[] = [];

  for (const t of def.existingTests) {
    const r = await runSandboxedCmd(
      sandbox,
      `node --import tsx --test ${t.files.join(' ')}`,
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

  // Check 4: PR acceptance tests (copied from host repo targetSha, executed inside sandbox)
  let prOk = true;
  const prDetails: string[] = [];

  for (const t of def.prTestFiles) {
    const showRes = await runHostCmd(
      'git',
      ['show', `${def.targetSha}:${t.file}`],
      repoRoot,
      30_000,
    );

    if (!showRes.ok) {
      throw new Error(
        `Failed to extract ${def.targetSha}:${t.file}: ${showRes.output}`,
      );
    }

    const dest = path.join(wsDir, t.file);
    mkdirSync(path.dirname(dest), {recursive: true});
    writeFileSync(dest, showRes.output, 'utf8');

    const relToPkg = path.relative(path.join(wsDir, t.cwd), dest);
    const r = await runSandboxedCmd(
      sandbox,
      `node --import tsx --test ${relToPkg}`,
      path.join(wsDir, t.cwd),
      90_000,
    );

    const passMatch = r.output.match(/# pass (\d+)/);
    const failMatch = r.output.match(/# fail (\d+)/);
    let summary: string;

    if (passMatch || failMatch) {
      summary = `pass=${passMatch?.[1] ?? '?'} fail=${failMatch?.[1] ?? '?'}`;
    } else if (r.ok) {
      summary = 'ok';
    } else {
      summary = r.output.split('\n').slice(-2).join(' | ').slice(0, 140);
    }

    if (!r.ok) prOk = false;
    prDetails.push(`${path.basename(t.file)} (${summary})`);
  }

  checks.push({
    name: 'pr-tests',
    passed: prOk,
    detail: prDetails.join('; '),
  });

  return changedLines.length;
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
    allowUnsandboxed: boolean;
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
    opts.modelId.startsWith('gpt-') ||
    opts.modelId.startsWith('o3') ||
    opts.modelId.startsWith('o4');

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
  let invalid = false;

  try {
    await createIsolatedSnapshotWorkspace(opts.repoRoot, wsDir, def.parentSha);

    // Validate regression test paths exist at parentSha before running the agent.
    for (const t of def.existingTests) {
      for (const f of t.files) {
        const full = path.join(wsDir, t.cwd, f);

        if (!existsSync(full)) {
          throw new Error(
            `Configured existing regression test missing at parentSha ${def.parentSha}: ${t.cwd}/${f}`,
          );
        }
      }
    }

    const sandbox = await createEvalSandbox(wsDir, opts.allowUnsandboxed);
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

    const turn = (await session.run(def.prompt)) as {
      status?: string;
      error?: string;
    };

    if (!turn || turn.status !== 'completed' || turn.error) {
      invalid = true;
      runError = `Model turn did not complete (status=${turn?.status ?? 'unknown'}${turn?.error ? `: ${turn.error}` : ''})`;
    } else {
      telemetry.filesChanged = await gradeWorkspace(
        def,
        opts.repoRoot,
        wsDir,
        sandbox,
        checks,
      );
    }
  } catch (err: unknown) {
    invalid = true;
    runError = err instanceof Error ? err.message : String(err);
  } finally {
    try {
      rmSync(wsDir, {recursive: true, force: true});
    } catch {
      // ignore
    }
  }

  const mainCost = computeCost(opts.modelId, mainTokens);
  const memCost = computeCost(opts.memoryModelId, memoryTokens);
  const totalCostUsd =
    mainCost !== null && memCost !== null ? mainCost + memCost : null;

  return {
    caseId: def.id,
    title: def.title,
    prNumber: def.prNumber,
    ...(invalid ? {invalid: true} : {}),
    wallMs: Math.round(performance.now() - t0),
    mainTokens,
    memoryTokens,
    totalCostUsd,
    telemetry,
    grade: finalizeChecks(checks, runError),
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
  const allowUnsandboxed = args['allow-unsandboxed'] === 'true';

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

  const suiteStart = performance.now();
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
        allowUnsandboxed,
      });

      results[idx] = res;
      const costStr =
        res.totalCostUsd !== null ? `$${res.totalCostUsd.toFixed(3)}` : 'n/a';

      console.error(
        `[${label}] DONE  ${def.id} | ${res.invalid ? 'INVALID' : `checks=${res.grade.passed}/${res.grade.total} (${res.grade.score}%)`} | rs=${res.telemetry.runScriptCalls} err=${res.telemetry.runScriptErrors} resets=${res.telemetry.contextResets} | ${costStr} | ${(res.wallMs / 1000).toFixed(1)}s${res.error ? ` | error=${res.error}` : ''}`,
      );
    }
  };

  await Promise.all(
    Array.from({length: Math.min(concurrency, cases.length)}, () => worker()),
  );

  const elapsedWallSec = +((performance.now() - suiteStart) / 1000).toFixed(1);
  const validResults = results.filter(r => !r.invalid && !r.error);
  const invalidCount = results.length - validResults.length;

  const report = {
    label,
    modelId,
    memoryModelId,
    effort,
    coreRoot,
    elapsedWallSec,
    invalidCount,
    timestamp: new Date().toISOString(),
    cases: results,
  };

  if (args.save) {
    writeFileSync(args.save, JSON.stringify(report, null, 2), 'utf8');
    console.error(`[${label}] Saved report to ${args.save}`);
  }

  const totalPassed = validResults.reduce((s, r) => s + r.grade.passed, 0);
  const totalChecks = validResults.reduce((s, r) => s + r.grade.total, 0);
  const fullCases = validResults.filter(
    r => r.grade.passed === r.grade.total,
  ).length;

  const hasCost = results.every(r => r.totalCostUsd !== null);
  const totalCost = hasCost
    ? +results.reduce((s, r) => s + (r.totalCostUsd ?? 0), 0).toFixed(4)
    : null;

  console.log(
    JSON.stringify(
      {
        label,
        casesPassed: `${fullCases}/${validResults.length}`,
        invalidCases: invalidCount,
        checksPassed: `${totalPassed}/${totalChecks}`,
        totalCostUsd: totalCost,
        elapsedWallSec,
      },
      null,
      2,
    ),
  );

  if (invalidCount > 0) {
    process.exitCode = 1;
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
