import {mkdir, writeFile} from 'node:fs/promises';
import path from 'node:path';

import {createVertex} from '@ai-sdk/google-vertex';
import {createVertexAnthropic} from '@ai-sdk/google-vertex/anthropic';
import {createOpenAI} from '@ai-sdk/openai';
import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';

import {runScriptTool} from '../../src/control/capabilities/tools/run-script.ts';
import {type ToolNamespace} from '../../src/control/capabilities/tools/tool-catalog.ts';
import {Session} from '../../src/control/loop/session.ts';
import {type MemoryEvent} from '../../src/intelligence/memory/index.ts';
import {modelHarnessFor} from '../../src/intelligence/models/harness/registry.ts';
import {MEMORY_EVENT} from '../../src/shared/constants.ts';
import {setupCase1} from './cases/case1-incident-mcp.ts';
import {setupCase2} from './cases/case2-codebase-audit.ts';
import {setupCase3} from './cases/case3-repo-refactor.ts';
import {setupCase4} from './cases/case4-fullstack-audit-fix.ts';
import type {CaseMetrics, CompactionRecord, EvalCaseSetup} from './types.ts';

// Pricing ($ per 1M tokens) from catalog-snapshot.json
const PRICING: Record<
  string,
  {input: number; cacheRead: number; cacheWrite?: number; output: number}
> = {
  'gemini-4-hydrogen': {input: 1.5, cacheRead: 0.075, output: 7.5},
  'gemini-4-neon': {input: 3.0, cacheRead: 0.15, output: 15.0},
  'gemini-3.8-flash': {input: 0.3, cacheRead: 0.03, output: 2.5},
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
};

function computeCost(
  modelId: string,
  t: {input: number; cacheRead: number; cacheWrite?: number; output: number},
): number {
  const p = PRICING[modelId] ?? {input: 1.5, cacheRead: 0.075, output: 7.5};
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

const VERTEX_PROJECT = process.env.GOOGLE_CLOUD_PROJECT ?? '804240560056';
const VERTEX_ANTHROPIC_PROJECT =
  process.env.VERTEX_ANTHROPIC_PROJECT ?? 'instance-ai-494613';

const VERTEX_LOCATION = process.env.GOOGLE_CLOUD_LOCATION ?? 'global';
const BIFROST_URL = process.env.BIFROST_URL ?? 'https://bifrost.n8n.cloud';
const MAIN_MODEL_ID = process.env.EVAL_MODEL ?? 'gemini-4-hydrogen';
const IS_CLAUDE = MAIN_MODEL_ID.startsWith('claude-');
const IS_OPENAI =
  MAIN_MODEL_ID.startsWith('openai/') || MAIN_MODEL_ID.startsWith('gpt-');

const MEMORY_MODEL_ID =
  process.env.EVAL_MEMORY_MODEL ??
  (IS_CLAUDE ? 'claude-haiku-5-5' : 'gemini-3.8-flash');

const EFFORT = process.env.EVAL_EFFORT ?? 'medium';

async function runCase(
  setup: EvalCaseSetup,
  variant: string,
): Promise<CaseMetrics> {
  const vertex = createVertex({
    project: VERTEX_PROJECT,
    location: VERTEX_LOCATION,
  });

  const vertexAnthropic = createVertexAnthropic({
    project: VERTEX_ANTHROPIC_PROJECT,
    location: VERTEX_LOCATION,
  });

  const bifrostOpenAI = createOpenAI({
    baseURL: `${BIFROST_URL.replace(/\/+$/, '')}/openai/v1`,
    apiKey: process.env.BIFROST_API_KEY ?? '',
  });

  const mainModel = IS_OPENAI
    ? bifrostOpenAI(MAIN_MODEL_ID)
    : IS_CLAUDE
      ? vertexAnthropic(MAIN_MODEL_ID)
      : vertex(MAIN_MODEL_ID);

  const memoryModel = MEMORY_MODEL_ID.startsWith('claude-')
    ? vertexAnthropic(MEMORY_MODEL_ID)
    : vertex(MEMORY_MODEL_ID);

  const modelHarness = IS_OPENAI
    ? modelHarnessFor({
        adapter: 'openai',
        providerId: 'bifrost',
        modelId: MAIN_MODEL_ID,
      })
    : IS_CLAUDE
      ? modelHarnessFor({
          adapter: 'anthropic',
          providerId: 'anthropic',
          modelId: MAIN_MODEL_ID,
        })
      : modelHarnessFor({
          adapter: 'google-vertex',
          providerId: 'google-vertex',
          modelId: MAIN_MODEL_ID,
        });

  const providerOptions = IS_OPENAI
    ? {
        openai: {
          reasoningEffort: EFFORT,
        },
      }
    : IS_CLAUDE
      ? {
          anthropic: {
            cacheControl: {type: 'ephemeral'},
            effort: EFFORT,
            thinking: {type: 'adaptive'},
          },
        }
      : {
          google: {
            thinkingConfig: {thinkingLevel: EFFORT, includeThoughts: true},
          },
        };

  const isCombined = variant === 'harness-v2' || variant.includes('combined');
  const isScriptOnly = variant === 'script-only';
  const isProdFlagOn =
    variant === 'flag-on' || variant === 'script-v2' || isScriptOnly;

  const isProdFlagOff = variant === 'flag-off';
  const isScriptV2 = variant === 'script-v2' || isScriptOnly;

  const enableScriptMode =
    isProdFlagOn ||
    variant === 'exp1-script-mode' ||
    variant === 'exp5-script-plus-catalog' ||
    isCombined;

  const enableMemoryOpt =
    isProdFlagOn ||
    isProdFlagOff ||
    variant === 'exp4-memory-opt' ||
    isCombined;

  const attachScriptTool =
    enableScriptMode &&
    ((setup.namespaces?.length ?? 0) > 0 ||
      isScriptV2 ||
      variant === 'harness-v2' ||
      variant === 'exp8-combined-code-script');

  // Match app default for small/memory model; memory-opt disables thinking on Observer for faster compaction
  const memoryProviderOptions = MEMORY_MODEL_ID.startsWith('claude-')
    ? {anthropic: {effort: 'low'}}
    : enableMemoryOpt
      ? {
          google: {
            thinkingConfig: {thinkingBudget: 0, includeThoughts: false},
          },
        }
      : {
          google: {
            thinkingConfig: {thinkingLevel: 'low', includeThoughts: false},
          },
        };

  const sandbox = new LocalSandbox({
    root: setup.workspaceDir,
    isolation: 'none',
    allowNetwork: 'off',
  });

  const compactionEvents: CompactionRecord[] = [];
  const toolCallsByName: Record<string, number> = {};
  const toolMeta = new Map<string, {name: string; startedAt: number}>();
  const errors: string[] = [];

  let steps = 0;
  let toolCalls = 0;
  let toolMs = 0;
  let llmMs = 0;
  let stepStartAt = 0;
  let currentTurn = 0;
  let compactionsObserved = 0;
  let compactionsResumed = 0;
  let compactionsReflected = 0;
  let compactionsFailed = 0;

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

  const runStart = Date.now();

  const session = new Session({
    model: mainModel,
    modelId: `${IS_OPENAI ? 'bifrost' : IS_CLAUDE ? 'anthropic' : 'google-vertex'}/${MAIN_MODEL_ID}`,
    providerOptions,
    modelHarness,
    sandbox,
    policy: 'yolo',
    contextWindow: setup.contextWindow,
    maxSteps: 60,
    watchWorkspace: false,
    ...(isScriptOnly ? {tools: {}} : {}),
    memory: {
      model: {
        model: memoryModel,
        providerOptions: memoryProviderOptions,
        contextWindow: 128_000,
      },
    },
    ...(setup.namespaces?.length || attachScriptTool
      ? {
          loadTools: async () => ({
            tools: attachScriptTool
              ? {
                  run_script: runScriptTool({
                    namespaces: setup.namespaces ?? [],
                  }),
                }
              : {},
            ...(setup.namespaces?.length
              ? {deferred: [...setup.namespaces] as ToolNamespace[]}
              : {}),
            ...(attachScriptTool
              ? {
                  sections: [
                    {
                      slot: 'mcp' as const,
                      title: 'Script mode',
                      body: isScriptOnly
                        ? 'Use `run_script` for all file reads, listings, searches, edits, shell commands, and multi-step MCP calls: run the whole workflow in one JS program (`fs.list`, `fs.read`, `fs.search`, `fs.edit`, `fs.multiEdit`, `fs.write`, `sh`, and `call`/`ns.tool`) using `Promise.all` for independent calls. Never return whole file contents or raw API pages from `run_script`; keep raw data in `state`, extract only the relevant snippets/counts, and perform edits and verification inside the script.'
                        : isScriptV2
                          ? 'Prefer `run_script` whenever a task needs multiple reads, searches, edits, shell checks, or MCP calls: run the whole workflow in one JS program (`fs.list`, `fs.read`, `fs.search`, `fs.edit`, `fs.multiEdit`, `fs.write`, `sh`, and `call`/`ns.tool`) using `Promise.all` for independent calls. Never return whole file contents or raw API pages from `run_script`; keep raw data in `state`, extract only the relevant snippets/counts, and perform edits and verification inside the script.'
                          : 'When you need to paginate, filter, join, or aggregate across multiple MCP tool calls, prefer `run_script` so large intermediate payloads stay out of context and only the compact summary returns. Keep raw records in `state` across calls instead of re-fetching.',
                    },
                  ],
                }
              : {}),
          }),
        }
      : {}),
    onMemory: (ev: MemoryEvent) => {
      if (ev.type === MEMORY_EVENT.observed) {
        memoryTokens.input += ev.usage.inputTokens;
        memoryTokens.output += ev.usage.outputTokens;
        memoryTokens.cacheRead += ev.usage.cacheReadTokens ?? 0;
        memoryTokens.cacheWrite += ev.usage.cacheWriteTokens ?? 0;
        if (ev.reflected) compactionsReflected++;
      } else if (ev.type === MEMORY_EVENT.failed) {
        errors.push(`memory failed: ${ev.error}`);
      }
    },
    onEvent: (event: CoreEvent) => {
      const now = Date.now();

      if (event.type === 'context.updated') {
        steps++;

        if (stepStartAt > 0) {
          llmMs += now - stepStartAt;
          stepStartAt = 0;
        }

        const s = event.step;

        if (s) {
          mainTokens.input += s.inputTokens ?? 0;
          mainTokens.cacheRead += s.cacheReadTokens ?? 0;
          mainTokens.cacheWrite += s.cacheWriteTokens ?? 0;
          mainTokens.output += s.outputTokens ?? 0;
          mainTokens.reasoning += s.reasoningTokens ?? 0;
        }
      } else if (event.type === 'tool.started') {
        if (!toolMeta.has(event.callId)) {
          toolMeta.set(event.callId, {name: event.tool, startedAt: now});
        }
      } else if (event.type === 'tool.finished') {
        toolCalls++;
        const meta = toolMeta.get(event.callId);
        const name = meta?.name ?? 'unknown';
        toolCallsByName[name] = (toolCallsByName[name] ?? 0) + 1;

        if (process.env.DEBUG_TOOLS === '1' && name === 'run_script') {
          console.log(
            `  [run_script] ok=${event.ok} summary=${event.summary ?? ''}`,
          );
        }

        if (meta !== undefined) {
          toolMs += now - meta.startedAt;
          toolMeta.delete(event.callId);
        }

        // Next step starts after tools finish
        stepStartAt = now;
      } else if (event.type === 'memory.updated') {
        compactionEvents.push({
          phase: event.phase,
          turn: currentTurn,
          atMs: now - runStart,
          durationMs: 'durationMs' in event ? event.durationMs : undefined,
          tokensBefore:
            'tokensBefore' in event ? event.tokensBefore : undefined,
          tokensAfter: 'tokensAfter' in event ? event.tokensAfter : undefined,
          reason: 'reason' in event ? event.reason : undefined,
        });

        if (event.phase === 'observed') compactionsObserved++;
        if (event.phase === 'resumed') compactionsResumed++;
        if (event.phase === 'failed') compactionsFailed++;
      } else if (event.type === 'turn.failed') {
        errors.push(`turn.failed: ${event.error}`);
      }
    },
  });

  const replies: string[] = [];
  const turnMs: number[] = [];

  try {
    for (let i = 0; i < setup.turns.length; i++) {
      currentTurn = i + 1;
      const tStart = Date.now();
      stepStartAt = tStart;
      const result = await session.run(setup.turns[i]!);
      const elapsed = Date.now() - tStart;
      turnMs.push(elapsed);
      replies.push(result.text);

      if (result.status !== 'completed') {
        errors.push(
          `Turn ${currentTurn} status: ${result.status} (${result.error ?? ''})`,
        );
      }

      // Wait for background observation between turns so Turn 2 can resume from it if crowded
      if (session.memorySettled) {
        await session.memorySettled;
      }
    }

    const wallMs = Date.now() - runStart;
    const grade = await setup.grade(replies, setup.workspaceDir);
    const mainCostUsd = computeCost(MAIN_MODEL_ID, mainTokens);
    const memoryCostUsd = computeCost(MEMORY_MODEL_ID, memoryTokens);

    return {
      caseId: setup.id,
      variant,
      modelId: MAIN_MODEL_ID,
      memoryModelId: MEMORY_MODEL_ID,
      wallMs,
      turnMs,
      steps,
      toolCalls,
      toolCallsByName,
      llmMs,
      toolMs,
      compactionsObserved,
      compactionsResumed,
      compactionsReflected,
      compactionsFailed,
      compactionEvents,
      mainTokens,
      memoryTokens,
      cacheHitRate:
        mainTokens.input > 0 ? mainTokens.cacheRead / mainTokens.input : 0,
      mainCostUsd,
      memoryCostUsd,
      totalCostUsd: mainCostUsd + memoryCostUsd,
      grade,
      errors,
    };
  } finally {
    await setup.cleanup?.();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const variant = args[0] ?? 'baseline';
  const target = args[1] ?? 'all'; // 'case1' | 'case2' | 'all'

  const setups: EvalCaseSetup[] = [];
  if (target === 'all' || target === 'case1') setups.push(await setupCase1());
  if (target === 'all' || target === 'case2') setups.push(await setupCase2());
  if (target === 'all' || target === 'case3' || target === 'case34')
    setups.push(await setupCase3());
  if (target === 'all' || target === 'case4' || target === 'case34')
    setups.push(await setupCase4());

  const results: CaseMetrics[] = [];

  for (const setup of setups) {
    console.log(
      `\n=== Running ${setup.id} [${variant}] (contextWindow=${setup.contextWindow}) ===`,
    );

    const m = await runCase(setup, variant);
    results.push(m);
    console.log(
      `Done ${m.caseId}: wall=${(m.wallMs / 1000).toFixed(1)}s | steps=${m.steps} | tools=${m.toolCalls} | compactions(obs=${m.compactionsObserved}, res=${m.compactionsResumed}) | tokens(in=${m.mainTokens.input}, cacheRead=${m.mainTokens.cacheRead}, out=${m.mainTokens.output}, memIn=${m.memoryTokens.input}, memOut=${m.memoryTokens.output}) | cost=$${m.totalCostUsd.toFixed(4)} | cache=${(m.cacheHitRate * 100).toFixed(1)}% | score=${m.grade.score}% (${m.grade.passed}/${m.grade.total})`,
    );

    console.log(`  toolsByName=${JSON.stringify(m.toolCallsByName)}`);

    for (const c of m.grade.checks) {
      if (!c.passed) console.log(`  FAIL ${c.name}: ${c.detail}`);
    }

    if (m.errors.length) console.log(`  ERRORS: ${m.errors.join('; ')}`);
  }

  const outDir = path.resolve('../../.n8n-loop/eval-results');
  await mkdir(outDir, {recursive: true});
  const outPath = path.join(
    outDir,
    `${MAIN_MODEL_ID.replace(/\//g, '_')}-${variant}-${target}-${Date.now()}.json`,
  );

  await writeFile(outPath, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nSaved results to ${outPath}`);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
