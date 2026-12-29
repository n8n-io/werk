import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {performance} from 'node:perf_hooks';
import {pathToFileURL} from 'node:url';

import {createAnthropic} from '@ai-sdk/anthropic';
import {createVertex} from '@ai-sdk/google-vertex';
import {createVertexAnthropic} from '@ai-sdk/google-vertex/anthropic';
import {createOpenAI} from '@ai-sdk/openai';
import type {SharedV4ProviderOptions} from '@ai-sdk/provider';
import type {CoreEvent, MemoryScope, MemoryStore} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import type {LanguageModel} from 'ai';

import {mergeProviders} from '../../src/control/capabilities/providers.ts';
import {harnessTools} from '../../src/harness/tools.ts';
import {memoryTools, Session} from '../../src/index.ts';
import type {MemoryEvent} from '../../src/intelligence/memory/index.ts';
import {modelHarnessFor} from '../../src/intelligence/models/harness/registry.ts';
import {MEMORY_EVENT} from '../../src/shared/constants.ts';
import {LARGE_CASES} from './cases/large.ts';
import {MEDIUM_CASES} from './cases/medium.ts';
import {SMALL_CASES} from './cases/small.ts';
import {REPO_SCOPE} from './fixtures.ts';
import type {
  EvalTier,
  ScriptModeTelemetry,
  SuiteCaseDefinition,
  SuiteCaseMetrics,
  SuiteRunReport,
} from './types.ts';

export const ALL_CASES: readonly SuiteCaseDefinition[] = [
  ...LARGE_CASES,
  ...MEDIUM_CASES,
  ...SMALL_CASES,
];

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
  'claude-opus-5-5': {
    input: 4.0,
    cacheRead: 0.2,
    cacheWrite: 5.0,
    output: 20.0,
  },
  'claude-haiku-5-5': {
    input: 0.1,
    cacheRead: 0.01,
    cacheWrite: 0.125,
    output: 0.5,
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
  const normalized = modelId.startsWith('openai/')
    ? modelId.slice('openai/'.length)
    : modelId;

  const p = PRICING[modelId] ?? PRICING[normalized];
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

export function classifyScriptError(output: string): string {
  if (/fetch is not defined/i.test(output)) return 'fetch';
  if (/process is not defined/i.test(output)) return 'process';

  if (/require is not defined|dynamic import callback/i.test(output)) {
    return 'require';
  }

  if (/SyntaxError:|Missing \} in template/i.test(output)) return 'syntax';
  if (/ENOENT:/i.test(output)) return 'enoent';
  if (/timedOut":true|timeout_ms/i.test(output)) return 'timeout';
  if (/Unknown namespace/i.test(output)) return 'unknownNamespace';
  if (/run_script aborted/i.test(output)) return 'aborted';

  return 'other';
}

export function selectCases(opts: {
  tier?: EvalTier | 'all';
  caseIds?: string[];
}): SuiteCaseDefinition[] {
  let list = [...ALL_CASES];

  if (opts.tier && opts.tier !== 'all') {
    list = list.filter(c => c.tier === opts.tier);
  }

  if (opts.caseIds?.length) {
    const wanted = new Set(opts.caseIds.map(s => s.toLowerCase()));
    list = list.filter(
      c =>
        wanted.has(c.id.toLowerCase()) ||
        [...wanted].some(w => c.id.toLowerCase().startsWith(w)),
    );
  }

  return list;
}

function loadDotEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};

  for (const p of [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '../../.env.local'),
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
      // ignore missing .env.local
    }
  }

  return out;
}

function resolveModels(
  modelSpec: string,
  memoryModelSpec: string,
  effort: string,
): {
  mainModel: LanguageModel;
  memoryModel: LanguageModel;
  fullModelId: string;
  providerOptions: SharedV4ProviderOptions;
  memoryProviderOptions: SharedV4ProviderOptions;
  modelHarness: ReturnType<typeof modelHarnessFor>;
} {
  const dotenv = loadDotEnvLocal();
  const isClaude = modelSpec.startsWith('claude-');
  const isOpenAi =
    modelSpec.startsWith('gpt-') ||
    modelSpec.startsWith('o3') ||
    modelSpec.startsWith('o4') ||
    modelSpec.startsWith('openai/');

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
  let modelHarness: ReturnType<typeof modelHarnessFor>;
  let providerOptions: SharedV4ProviderOptions;

  if (isOpenAi) {
    const apiKey = process.env.OPENAI_API_KEY ?? dotenv.OPENAI_API_KEY ?? '';
    mainModel = createOpenAI({apiKey})(modelSpec);
    fullModelId = `openai/${modelSpec}`;
    modelHarness = modelHarnessFor({
      adapter: 'openai',
      providerId: 'openai',
      modelId: modelSpec,
    });

    providerOptions = {openai: {reasoningEffort: effort}};
  } else if (isClaude) {
    const directKey = process.env.ANTHROPIC_API_KEY ?? dotenv.ANTHROPIC_API_KEY;
    mainModel = directKey
      ? createAnthropic({apiKey: directKey})(modelSpec)
      : vertexAnthropic(modelSpec);

    fullModelId = `anthropic/${modelSpec}`;
    modelHarness = modelHarnessFor({
      adapter: 'anthropic',
      providerId: 'anthropic',
      modelId: modelSpec,
    });

    providerOptions = {
      anthropic: {
        cacheControl: {type: 'ephemeral'},
        effort,
        thinking: {type: 'adaptive'},
      },
    };
  } else {
    mainModel = vertex(modelSpec);
    fullModelId = `google-vertex/${modelSpec}`;
    modelHarness = modelHarnessFor({
      adapter: 'google-vertex',
      providerId: 'google-vertex',
      modelId: modelSpec,
    });

    providerOptions = {
      google: {
        thinkingConfig: {thinkingLevel: effort, includeThoughts: true},
      },
    };
  }

  const memoryModel = memoryModelSpec.startsWith('claude-')
    ? vertexAnthropic(memoryModelSpec)
    : vertex(memoryModelSpec);

  const memoryProviderOptions: SharedV4ProviderOptions =
    memoryModelSpec.startsWith('claude-')
      ? {anthropic: {effort: 'low'}}
      : {google: {thinkingConfig: {thinkingBudget: 0, includeThoughts: false}}};

  return {
    mainModel,
    memoryModel,
    fullModelId,
    providerOptions,
    memoryProviderOptions,
    modelHarness,
  };
}

export async function runSuiteCase(
  def: SuiteCaseDefinition,
  opts: {
    modelId: string;
    memoryModelId: string;
    effort: string;
    verbose?: boolean;
    allowUnsandboxed?: boolean;
  },
): Promise<SuiteCaseMetrics> {
  const setup = await def.setup();
  const {
    mainModel,
    memoryModel,
    fullModelId,
    providerOptions,
    memoryProviderOptions,
    modelHarness,
  } = resolveModels(opts.modelId, opts.memoryModelId, opts.effort);

  let sandbox = new LocalSandbox({
    root: setup.workspaceDir,
    isolation: process.platform === 'linux' ? 'bubblewrap' : 'auto',
    allowNetwork: setup.allowNetwork ?? 'off',
  });

  let isolated = false;

  if (sandbox.canEscalate) {
    try {
      const probe = await sandbox.exec('echo sandbox-probe', {
        cwd: setup.workspaceDir,
        timeoutMs: 5_000,
      });

      isolated = probe.exitCode === 0 && !probe.timedOut;
    } catch {
      isolated = false;
    }
  }

  if (!isolated) {
    if (!opts.allowUnsandboxed) {
      throw new Error(
        `OS sandbox isolation is unavailable or failed to start on ${process.platform}. Re-run with --allow-unsandboxed only if you accept running model-generated commands on the host.`,
      );
    }

    sandbox = new LocalSandbox({
      root: setup.workspaceDir,
      isolation: 'none',
      allowNetwork: setup.allowNetwork ?? 'off',
    });
  } else {
    // Keep sandbox.canEscalate === true so LocalSandbox.exec keeps OS isolation enabled,
    // while forcing unsandboxed: false so policy: 'yolo' can never promote commands to the host.
    const origExec = sandbox.exec.bind(sandbox);
    sandbox.exec = (command, execOpts = {}) =>
      origExec(command, {...execOpts, unsandboxed: false});
  }

  const telemetry: ScriptModeTelemetry = {
    steps: 0,
    toolCalls: 0,
    toolCallsByName: {},
    runScriptCalls: 0,
    batchedScriptCalls: 0,
    singleOpScriptCalls: 0,
    shForFsCalls: 0,
    filesParamCalls: 0,
    backgroundCalls: 0,
    stateUsedCalls: 0,
    stateLastUsedCalls: 0,
    readImageCalls: 0,
    readImagePaths: [],
    historyCalls: 0,
    runtimeErrors: 0,
    errorKinds: {},
    failedEdits: 0,
    spilledOutputs: 0,
    memoryPauses: 0,
    redundantFileReads: 0,
    totalOutputBytes: 0,
    compactionsObserved: 0,
    compactionsResumed: 0,
    compactionsReflected: 0,
    compactionsFailed: 0,
  };

  const mainTokens = {
    input: 0,
    cacheRead: 0,
    cacheWrite: 0,
    output: 0,
    reasoning: 0,
  };

  const memoryTokens = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };

  const errors: string[] = [];
  const callMeta = new Map<
    string,
    {tool: string; startedAt: number; code: string}
  >();

  const fileReadCounts = new Map<string, number>();
  let llmMs = 0;
  let toolMs = 0;
  let stepStartAt = 0;

  const memoryProvider = setup.memoryEntries?.length
    ? memoryTools({
        store: {
          find: async ({scopes}: {scopes: MemoryScope[]}) =>
            (setup.memoryEntries ?? []).filter(e =>
              scopes.some(s => s.kind === e.scope.kind),
            ),
          scopes: async () => [],
          watch: () => () => {},
        } as unknown as MemoryStore,
        threadId: `suite-${setup.id}`,
        project: REPO_SCOPE,
        strength: () => ({}),
      })
    : undefined;

  const namespaces = setup.namespaces ? [...setup.namespaces] : [];
  const session = new Session({
    model: mainModel,
    modelId: fullModelId,
    providerOptions,
    modelHarness,
    sandbox,
    policy: 'yolo',
    contextWindow: setup.contextWindow,
    maxSteps: setup.maxSteps ?? 28,
    watchWorkspace: false,
    memory: {
      model: {
        model: memoryModel,
        providerOptions: memoryProviderOptions,
        contextWindow: 128_000,
      },
    },
    loadTools: async () => {
      const base = await harnessTools({
        skills: {
          projectDirs: [setup.workspaceDir],
          home: setup.workspaceDir,
          appDir: setup.workspaceDir,
        },
        services: namespaces.length
          ? {
              provider: {tools: {}, deferred: namespaces},
              namespaces,
            }
          : undefined,
      });

      return memoryProvider ? mergeProviders(base, await memoryProvider) : base;
    },
    onMemory: (ev: MemoryEvent) => {
      if (ev.type === MEMORY_EVENT.observed) {
        telemetry.compactionsObserved++;
        memoryTokens.input += ev.usage.inputTokens;
        memoryTokens.output += ev.usage.outputTokens;
        memoryTokens.cacheRead += ev.usage.cacheReadTokens ?? 0;
        memoryTokens.cacheWrite += ev.usage.cacheWriteTokens ?? 0;
        if (ev.reflected) telemetry.compactionsReflected++;
      } else if (ev.type === MEMORY_EVENT.failed) {
        telemetry.compactionsFailed++;
        errors.push(`memory failed: ${ev.error}`);
      }
    },
    onEvent: (ev: CoreEvent) => {
      const now = Date.now();

      if (ev.type === 'context.updated') {
        telemetry.steps++;

        if (stepStartAt > 0) {
          llmMs += now - stepStartAt;
          stepStartAt = 0;
        }

        const s = ev.step;

        if (s) {
          mainTokens.input += s.inputTokens ?? 0;
          mainTokens.cacheRead += s.cacheReadTokens ?? 0;
          mainTokens.cacheWrite += s.cacheWriteTokens ?? 0;
          mainTokens.output += s.outputTokens ?? 0;
          mainTokens.reasoning += s.reasoningTokens ?? 0;
        }
      } else if (ev.type === 'memory.updated') {
        if (ev.phase === 'resumed') telemetry.compactionsResumed++;
      } else if (ev.type === 'tool.started') {
        const inp = (ev.input ?? {}) as Record<string, unknown>;
        const code = typeof inp.code === 'string' ? inp.code : '';
        callMeta.set(ev.callId, {tool: ev.tool, startedAt: now, code});

        if (ev.tool === 'run_script') {
          if (Array.isArray(inp.files) && inp.files.length > 0) {
            telemetry.filesParamCalls++;
          }

          if (inp.background === true) telemetry.backgroundCalls++;
          if (/\bstate\.|\bstate\[/.test(code)) telemetry.stateUsedCalls++;
          if (/state\._last/.test(code)) telemetry.stateLastUsedCalls++;

          if (/\bfs\.readImage\b/.test(code)) {
            telemetry.readImageCalls++;

            for (const m of code.matchAll(
              /fs\.readImage\s*\(\s*['"`]([^'"`]+)['"`]/g,
            )) {
              if (m[1]) telemetry.readImagePaths?.push(m[1]);
            }
          }

          if (/\bhistory\./.test(code)) telemetry.historyCalls++;

          if (/sh\s*\([^)]*\b(?:cat|head|tail|sed|awk|rg|grep)\b/.test(code)) {
            telemetry.shForFsCalls++;
          }

          for (const m of code.matchAll(
            /fs\.read\s*\(\s*['"`]([^'"`]+)['"`]/g,
          )) {
            const p = m[1];
            if (!p) continue;
            const next = (fileReadCounts.get(p) ?? 0) + 1;
            fileReadCounts.set(p, next);
            if (next > 1) telemetry.redundantFileReads++;
          }
        }
      } else if (ev.type === 'tool.finished') {
        telemetry.toolCalls++;
        const started = callMeta.get(ev.callId);
        const toolName = started?.tool ?? 'unknown';
        telemetry.toolCallsByName[toolName] =
          (telemetry.toolCallsByName[toolName] ?? 0) + 1;

        if (started) {
          toolMs += now - started.startedAt;
          callMeta.delete(ev.callId);
        }

        const out = String(ev.output ?? '');
        telemetry.totalOutputBytes += Buffer.byteLength(out, 'utf8');

        // Restart LLM timer for the next model continuation call after tool execution finishes.
        stepStartAt = now;

        if (
          /All of it is saved at|The full output is \d+ characters|savedInState|state\._last/i.test(
            out,
          )
        ) {
          telemetry.spilledOutputs++;
        }

        const isMemoryPause = /Action paused before execution/.test(out);
        if (isMemoryPause) telemetry.memoryPauses++;

        if (toolName === 'run_script') {
          telemetry.runScriptCalls++;
          const isErrText =
            !ev.ok ||
            /^Error: run_script failed|"timedOut":true|run_script aborted|AI_InvalidToolInputError/i.test(
              out,
            );

          if (isMemoryPause) {
            // Already counted above across all tools.
          } else if (isErrText) {
            telemetry.runtimeErrors++;
            const kind = classifyScriptError(out);
            telemetry.errorKinds[kind] = (telemetry.errorKinds[kind] ?? 0) + 1;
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

              if (parsed.meta?.calls === 1) telemetry.singleOpScriptCalls++;
              else if ((parsed.meta?.calls ?? 0) >= 2) {
                telemetry.batchedScriptCalls++;
              }

              if (typeof parsed.meta?.failedEditsCount === 'number') {
                telemetry.failedEdits += parsed.meta.failedEditsCount;
              } else if (Array.isArray(parsed.failedEdits)) {
                telemetry.failedEdits += parsed.failedEdits.length;
              }
            } catch {
              // non-JSON output
            }
          }
        }

        if (opts.verbose) {
          console.log(
            `  [${setup.id}] ${toolName} ok=${ev.ok} bytes=${out.length}`,
          );
        }
      }
    },
  });

  const replies: string[] = [];
  const turnMs: number[] = [];
  const mcpCallsByTurn: number[] = [];
  const runStart = performance.now();

  try {
    let prevMcp = 0;
    let invalid = false;

    for (const prompt of setup.turns) {
      stepStartAt = Date.now();
      const t0 = performance.now();
      const reply = await session.run(prompt);

      if (reply.status !== 'completed' || reply.error) {
        invalid = true;
        errors.push(`Turn status: ${reply.status} (${reply.error ?? ''})`);
        turnMs.push(Math.round(performance.now() - t0));
        replies.push(reply.text);
        break;
      }

      if (session.memorySettled) {
        await session.memorySettled;
      }

      turnMs.push(Math.round(performance.now() - t0));
      replies.push(reply.text);
      const curMcp = setup.getMcpCallCount?.() ?? 0;
      mcpCallsByTurn.push(curMcp - prevMcp);
      prevMcp = curMcp;
    }

    let grade: SuiteCaseMetrics['grade'];

    if (invalid) {
      grade = {
        score: 0,
        passed: 0,
        total: 1,
        checks: [
          {
            name: 'turn-completed',
            passed: false,
            detail: errors[0] ?? 'Turn failed before grading',
          },
        ],
      };
    } else {
      try {
        grade = await setup.grade({
          workspaceDir: setup.workspaceDir,
          replies,
          telemetry,
          mcpCallsByTurn,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push(`Grader threw: ${msg}`);
        grade = {
          score: 0,
          passed: 0,
          total: 1,
          checks: [
            {
              name: 'grader-execution',
              passed: false,
              detail: `Grader failed: ${msg}`,
            },
          ],
        };
      }
    }

    const wallMs = Math.round(performance.now() - runStart);
    const mainCostUsd = computeCost(opts.modelId, mainTokens);
    const memoryCostUsd = computeCost(opts.memoryModelId, memoryTokens);
    const totalCostUsd =
      mainCostUsd !== null && memoryCostUsd !== null
        ? mainCostUsd + memoryCostUsd
        : null;

    const cacheHitRate =
      mainTokens.input > 0 ? mainTokens.cacheRead / mainTokens.input : 0;

    return {
      caseId: setup.id,
      tier: setup.tier,
      name: setup.name,
      ...(invalid ? {invalid: true} : {}),
      targetResets: setup.targetResets,
      modelId: opts.modelId,
      memoryModelId: opts.memoryModelId,
      wallMs,
      turnMs,
      llmMs,
      toolMs,
      mainTokens,
      memoryTokens,
      cacheHitRate,
      mainCostUsd,
      memoryCostUsd,
      totalCostUsd,
      telemetry,
      grade,
      errors,
    };
  } finally {
    await setup.cleanup?.();
  }
}

export function formatComparison(
  before: SuiteRunReport,
  after: SuiteRunReport,
): string {
  const byId = new Map(before.cases.map(c => [c.caseId, c]));
  const lines = [
    `Comparison: ${before.label} (${before.modelId}) -> ${after.label} (${after.modelId})`,
  ];

  for (const cur of after.cases) {
    const prev = byId.get(cur.caseId);
    if (!prev) continue;

    if (prev.invalid || cur.invalid) {
      lines.push(
        `  ${cur.caseId}: EXCLUDED (invalid: before=${Boolean(prev.invalid)}, after=${Boolean(cur.invalid)})`,
      );

      continue;
    }

    const dScore = cur.grade.score - prev.grade.score;
    const dErr = cur.telemetry.runtimeErrors - prev.telemetry.runtimeErrors;
    const dCalls = cur.telemetry.runScriptCalls - prev.telemetry.runScriptCalls;
    const dResets =
      cur.telemetry.compactionsResumed - prev.telemetry.compactionsResumed;

    lines.push(
      `  ${cur.caseId}: score ${prev.grade.score}->${cur.grade.score} (${dScore >= 0 ? '+' : ''}${dScore}), ` +
        `rs ${prev.telemetry.runScriptCalls}->${cur.telemetry.runScriptCalls} (${dCalls >= 0 ? '+' : ''}${dCalls}), ` +
        `err ${prev.telemetry.runtimeErrors}->${cur.telemetry.runtimeErrors} (${dErr >= 0 ? '+' : ''}${dErr}), ` +
        `resets ${prev.telemetry.compactionsResumed}->${cur.telemetry.compactionsResumed} (${dResets >= 0 ? '+' : ''}${dResets})`,
    );
  }

  return lines.join('\n');
}

function parseArgs(argv: string[]) {
  const get = (flag: string): string | undefined => {
    const idx = argv.indexOf(flag);

    return idx >= 0 ? argv[idx + 1] : undefined;
  };

  const caseIds: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const nextArg = argv[i + 1];

    if (argv[i] === '--case' && nextArg) {
      caseIds.push(
        ...nextArg
          .split(',')
          .map(s => s.trim())
          .filter(Boolean),
      );
    }
  }

  return {
    list: argv.includes('--list'),
    verbose: argv.includes('--verbose'),
    allowUnsandboxed: argv.includes('--allow-unsandboxed'),
    tier: (get('--tier') ?? 'all') as EvalTier | 'all',
    caseIds,
    modelId: get('--model') ?? process.env.EVAL_MODEL ?? 'gemini-4-neon',
    memoryModelId:
      get('--memory-model') ??
      process.env.EVAL_MEMORY_MODEL ??
      ((get('--model') ?? '').startsWith('claude-')
        ? 'claude-haiku-5-5'
        : 'gemini-3.8-flash'),
    effort: get('--effort') ?? process.env.EVAL_EFFORT ?? 'medium',
    label: get('--label') ?? 'run',
    save: get('--save'),
    compare: get('--compare'),
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cases = selectCases({tier: args.tier, caseIds: args.caseIds});

  if (args.list) {
    for (const c of cases) {
      console.log(
        `${c.tier.toUpperCase().padEnd(6)} ${c.id.padEnd(42)} resets=${c.targetResets.padEnd(11)} ${c.name}`,
      );
    }

    return;
  }

  console.log(
    `Running ${cases.length} script-mode evals (model=${args.modelId}, memory=${args.memoryModelId}, effort=${args.effort})`,
  );

  const results: SuiteCaseMetrics[] = [];

  for (const c of cases) {
    console.log(`\n▶ [${c.tier.toUpperCase()}] ${c.id} — ${c.name}`);
    const m = await runSuiteCase(c, {
      modelId: args.modelId,
      memoryModelId: args.memoryModelId,
      effort: args.effort,
      verbose: args.verbose,
      allowUnsandboxed: args.allowUnsandboxed,
    });

    results.push(m);
    const costStr =
      m.totalCostUsd !== null ? `$${m.totalCostUsd.toFixed(4)}` : 'n/a';

    console.log(
      `  ${m.invalid ? 'INVALID' : `score=${m.grade.score}% (${m.grade.passed}/${m.grade.total})`} | rs=${m.telemetry.runScriptCalls} (batched=${m.telemetry.batchedScriptCalls}, err=${m.telemetry.runtimeErrors}, editsFail=${m.telemetry.failedEdits}) | resets=${m.telemetry.compactionsResumed} | ${(m.wallMs / 1000).toFixed(1)}s | ${costStr}`,
    );

    if (m.errors.length > 0) {
      for (const e of m.errors) console.error(`    error: ${e}`);
    }

    for (const chk of m.grade.checks) {
      console.log(`    ${chk.passed ? '✓' : '✗'} ${chk.name}: ${chk.detail}`);
    }
  }

  const report: SuiteRunReport = {
    label: args.label,
    timestamp: new Date().toISOString(),
    modelId: args.modelId,
    memoryModelId: args.memoryModelId,
    effort: args.effort,
    cases: results,
  };

  if (args.save) {
    mkdirSync(path.dirname(path.resolve(args.save)), {recursive: true});
    writeFileSync(args.save, JSON.stringify(report, null, 2));
    console.log(`\nSaved report to ${args.save}`);
  }

  if (args.compare) {
    const prev = JSON.parse(
      readFileSync(args.compare, 'utf8'),
    ) as SuiteRunReport;

    console.log('\n' + formatComparison(prev, report));
  }

  if (results.some(r => r.invalid)) {
    process.exitCode = 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href
) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}
