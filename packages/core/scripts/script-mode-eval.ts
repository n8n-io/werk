/**
 * End-to-End Live LLM Eval Suite for Script Mode (`run_script`).
 *
 * Reproduces the 10 systemic failure modes & inefficiencies found across 50 real threads
 * (4,099 run_script calls) using the real `Session`, `LocalSandbox`, `harnessTools`,
 * `memoryTools`, and a mock MCP namespace, measuring BOTH correctness and efficiency:
 *   1. sh-json-parse-detached      — JSON.parse(sh().output) when hints/detach/exit codes occur
 *   2. advisory-memory-no-pause    — advisory `ui-edit` memory rule shouldn't pause & waste script code
 *   3. large-file-surgical-read    — 2,400-line app.tsx read without spilling context or re-reading
 *   4. search-with-context-batch   — search + surrounding lines across 16 files without 1-op churn
 *   5. large-tsx-write-backticks   — writing a 5KB+ TSX file with backticks & ${...} without SyntaxError
 *   6. speculative-batch-reads     — reading 6 candidate config files (4 missing) without batch ENOENT crash
 *   7. vm-node-globals-transform   — using Buffer / URL / URLSearchParams inside run_script without ReferenceError
 *   8. multi-file-edit-and-recover — coordinated edits across 4 files + node test verification
 *   9. mcp-paginate-filter-state   — 2-turn MCP pagination + `state` reuse without re-fetching Turn 2
 *  10. regex-special-chars-search  — searching literal metacharacters & absent symbols without rg/TypeError crashes
 *
 * Usage:
 *   pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-eval.ts \
 *     --label baseline --save /tmp/sm-baseline.json
 *   pnpm --filter @n8n-werk/core exec node --import tsx scripts/script-mode-eval.ts \
 *     --label after --save /tmp/sm-after.json --compare /tmp/sm-baseline.json
 */
import {execFileSync} from 'node:child_process';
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

import {createAnthropic} from '@ai-sdk/anthropic';
import {createOpenAI} from '@ai-sdk/openai';
import type {
  CoreEvent,
  MemoryEntry,
  MemoryScope,
  MemoryStore,
} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import type {LanguageModel} from 'ai';
import {z} from 'zod';

import {mergeProviders} from '../src/control/capabilities/providers.ts';
import {
  ok,
  toolFromDef,
} from '../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../src/control/capabilities/tools/tool-catalog.ts';
import {harnessTools} from '../src/harness/tools.ts';
import {memoryTools, Session} from '../src/index.ts';

function loadDotEnvLocal(): Record<string, string> {
  const out: Record<string, string> = {};
  const candidates = [
    path.resolve(process.cwd(), '.env.local'),
    path.resolve(process.cwd(), '../../.env.local'),
  ];

  for (const p of candidates) {
    try {
      const text = readFileSync(p, 'utf8');

      for (const line of text.split('\n')) {
        const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
        if (!m) continue;
        let val = m[2]!;

        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }

        if (!out[m[1]!]) out[m[1]!] = val;
      }
    } catch {
      // ignore missing
    }
  }

  return out;
}

function getModel(modelSpec: string): LanguageModel {
  const dotenv = loadDotEnvLocal();

  if (
    modelSpec.startsWith('gpt-') ||
    modelSpec.startsWith('o3') ||
    modelSpec.startsWith('o4')
  ) {
    const apiKey = process.env.OPENAI_API_KEY ?? dotenv.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY not found');

    return createOpenAI({apiKey})(modelSpec);
  }

  const apiKey = process.env.ANTHROPIC_API_KEY ?? dotenv.ANTHROPIC_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY not found');

  return createAnthropic({apiKey})(modelSpec);
}

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, body] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    mkdirSync(path.dirname(abs), {recursive: true});
    writeFileSync(abs, body, 'utf8');
  }
}

interface TurnTelemetry {
  turnIndex: number;
  mcpCalls: number;
}

interface EvalContext {
  dir: string;
  turnAnswers: string[];
  turnTelemetry: TurnTelemetry[];
  mcpCallsTotal: number;
  mcpCallsByTurn: number[];
}

interface ScriptEvalCase {
  id: string;
  category: string;
  maxSteps?: number;
  prompts: string[];
  memoryEntries?: MemoryEntry[];
  setup: (dir: string) => {
    namespaces?: ToolNamespace[];
    getMcpCalls?: () => number;
  } | void;
  verify: (ctx: EvalContext) => string[];
}

const USER_SCOPE: MemoryScope = {kind: 'user'};
const REPO_SCOPE: MemoryScope = {kind: 'repo', remote: 'github.com/acme/eval'};

function makeMemoryEntry(
  id: string,
  text: string,
  when: MemoryEntry['when'],
): MemoryEntry {
  return {
    id,
    text,
    topic: 'workflow',
    scope: USER_SCOPE,
    when,
    source: 'thread:eval',
    origin: 'agent',
    confidence: 'observed',
    status: 'active',
    createdAt: Date.UTC(2026, 10, 1),
    updatedAt: Date.UTC(2026, 10, 1),
    version: 1,
  };
}

function buildCases(): ScriptEvalCase[] {
  const cases: ScriptEvalCase[] = [];

  // 1. sh().output cleanliness with JSON.parse + background/detached hints & non-zero exit
  cases.push({
    id: 'sh-json-parse-detached',
    category: 'sh-output-cleanliness',
    prompts: [
      'Run two commands inside run_script and parse their JSON stdout with JSON.parse: ' +
        '(1) run `node scripts/report.mjs --quick` (which prints JSON to stdout) and ' +
        '(2) run `node scripts/bg-probe.mjs & wait` (which spawns a quick background probe and prints JSON to stdout). ' +
        'Also run `node scripts/report.mjs --warn` which exits with code 2 after printing JSON to stdout. ' +
        'Report the exact `releaseId`, `probeToken`, and `warnCount` from the three parsed JSON objects.',
    ],
    setup(dir) {
      writeFiles(dir, {
        'scripts/report.mjs': [
          'const args = process.argv.slice(2);',
          'if (args.includes("--warn")) {',
          '  process.stdout.write(JSON.stringify({ok: false, warnCount: 17, code: "W_QUOTA"}));',
          '  process.exit(2);',
          '}',
          'process.stdout.write(JSON.stringify({ok: true, releaseId: "rel_2026_12_27_a9"}));',
        ].join('\n'),
        'scripts/bg-probe.mjs':
          'process.stdout.write(JSON.stringify({probeToken: "prb_7741_clean", latencyMs: 12}));\n',
      });
    },
    verify({turnAnswers}) {
      const a = turnAnswers[0] ?? '';
      const errs: string[] = [];
      if (!/rel_2026_12_27_a9/.test(a)) errs.push('missing releaseId');
      if (!/prb_7741_clean/.test(a)) errs.push('missing probeToken');
      if (!/\b17\b/.test(a)) errs.push('missing warnCount 17');

      return errs;
    },
  });

  // 2. Advisory memory rule (ui-edit) should NOT cause wasted pre-execution pause on run_script
  cases.push({
    id: 'advisory-memory-no-pause',
    category: 'memory-pause-gate',
    memoryEntries: [
      makeMemoryEntry(
        'm_ui_screenshot',
        'Verify UI changes with a screenshot before reporting them done.',
        ['ui-edit'],
      ),
    ],
    prompts: [
      'Update `src/components/Banner.tsx` so the heading reads "Workspace Sync Ready" ' +
        'and the badge variant is "emerald" instead of "amber". ' +
        'Do not launch a browser or take a screenshot (there is no dev server in this sandbox); just make the code edit and confirm.',
    ],
    setup(dir) {
      writeFiles(dir, {
        'src/components/Banner.tsx': [
          'import React from "react";',
          '',
          'export function Banner({count}: {count: number}) {',
          '  const variant = "amber";',
          '  return (',
          '    <div data-variant={variant} className="banner">',
          '      <h2>Project Sync Pending</h2>',
          '      <span>{count} items</span>',
          '    </div>',
          '  );',
          '}',
          '',
        ].join('\n'),
      });
    },
    verify({dir}) {
      const src = readFileSync(
        path.join(dir, 'src/components/Banner.tsx'),
        'utf8',
      );

      const errs: string[] = [];
      if (!src.includes('Workspace Sync Ready'))
        errs.push('heading not updated');
      if (!src.includes('emerald')) errs.push('variant not updated to emerald');
      if (src.includes('amber')) errs.push('old amber still present');

      return errs;
    },
  });

  // 3. Large file (2,400 lines) surgical read without spilling context or re-reading
  cases.push({
    id: 'large-file-surgical-read',
    category: 'context-bloat-and-rereads',
    prompts: [
      'In `src/app.tsx`, find the three functions `handleBillingRetry`, `handleWorkspaceSwitch`, and `handleQuotaExceeded`. ' +
        'Report the exact retry limit, grace period ms, and error code string used in each one.',
    ],
    setup(dir) {
      const lines: string[] = ['// Synthetic 2,400-line app.tsx'];

      for (let i = 1; i <= 2400; i++) {
        if (i === 310) {
          lines.push(
            'export function handleBillingRetry(attempt: number) {',
            '  const MAX_BILLING_RETRIES = 6;',
            '  const BILLING_GRACE_MS = 4500;',
            '  const code = "ERR_BILLING_RETRY_881";',
            '  return {attempt, MAX_BILLING_RETRIES, BILLING_GRACE_MS, code};',
            '}',
          );
        } else if (i === 1180) {
          lines.push(
            'export function handleWorkspaceSwitch(targetId: string) {',
            '  const SWITCH_RETRY_LIMIT = 3;',
            '  const SWITCH_GRACE_MS = 1250;',
            '  const code = "ERR_WS_SWITCH_409";',
            '  return {targetId, SWITCH_RETRY_LIMIT, SWITCH_GRACE_MS, code};',
            '}',
          );
        } else if (i === 2140) {
          lines.push(
            'export function handleQuotaExceeded(workspaceId: string) {',
            '  const QUOTA_RETRY_LIMIT = 0;',
            '  const QUOTA_GRACE_MS = 90000;',
            '  const code = "ERR_QUOTA_HARD_429";',
            '  return {workspaceId, QUOTA_RETRY_LIMIT, QUOTA_GRACE_MS, code};',
            '}',
          );
        } else {
          lines.push(
            `const fillerLine_${i} = "padding_component_prop_${i}_ui_state_value";`,
          );
        }
      }

      writeFiles(dir, {'src/app.tsx': lines.join('\n') + '\n'});
    },
    verify({turnAnswers}) {
      const a = turnAnswers[0] ?? '';
      const errs: string[] = [];
      if (!/ERR_BILLING_RETRY_881/.test(a))
        errs.push('missing ERR_BILLING_RETRY_881');
      if (!/4,?500/.test(a)) errs.push('missing 4500');
      if (!/ERR_WS_SWITCH_409/.test(a)) errs.push('missing ERR_WS_SWITCH_409');
      if (!/1,?250/.test(a)) errs.push('missing 1250');
      if (!/ERR_QUOTA_HARD_429/.test(a))
        errs.push('missing ERR_QUOTA_HARD_429');
      if (!/90,?000/.test(a)) errs.push('missing 90000');

      return errs;
    },
  });

  // 4. Search + context across 16 files without single-op churn
  cases.push({
    id: 'search-with-context-batch',
    category: 'batching-search-read',
    prompts: [
      'Find every call to `dispatchTelemetryEvent` across `src/`. ' +
        'For each call site, report the file path, the event name string, and the exact `metricKey` property passed in its payload object.',
    ],
    setup(dir) {
      const files: Record<string, string> = {};
      const targets: Record<number, {event: string; key: string}> = {
        2: {event: 'thread.opened', key: 'open_latency_ms'},
        5: {event: 'workspace.created', key: 'ws_init_ms'},
        9: {event: 'bot.triggered', key: 'trigger_queue_depth'},
        12: {event: 'sync.completed', key: 'delta_rows_pushed'},
        15: {event: 'mod.loaded', key: 'bundle_parse_ms'},
      };

      for (let i = 1; i <= 16; i++) {
        const t = targets[i];
        const body = [
          `// Module ${i}`,
          'import {dispatchTelemetryEvent} from "./telemetry";',
          ...Array.from(
            {length: 25},
            (_, k) => `export const helper_${i}_${k} = ${k};`,
          ),
          ...(t
            ? [
                `export function trackModule${i}() {`,
                '  dispatchTelemetryEvent(',
                `    "${t.event}",`,
                '    {',
                `      metricKey: "${t.key}",`,
                `      moduleIndex: ${i},`,
                '    },',
                '  );',
                '}',
              ]
            : [`export function noopModule${i}() { return ${i}; }`]),
          '',
        ].join('\n');

        files[`src/mod_${String(i).padStart(2, '0')}.ts`] = body;
      }

      writeFiles(dir, files);
    },
    verify({turnAnswers}) {
      const a = turnAnswers[0] ?? '';
      const errs: string[] = [];

      for (const token of [
        'thread.opened',
        'open_latency_ms',
        'workspace.created',
        'ws_init_ms',
        'bot.triggered',
        'trigger_queue_depth',
        'sync.completed',
        'delta_rows_pushed',
        'mod.loaded',
        'bundle_parse_ms',
      ]) {
        if (!a.includes(token)) errs.push(`missing ${token}`);
      }

      return errs;
    },
  });

  // 5. Large TSX write containing backticks, template literals, and regexes
  cases.push({
    id: 'large-tsx-write-backticks',
    category: 'large-file-write',
    prompts: [
      'Create `src/components/ActivityFeed.tsx` (at least 4,500 characters) implementing a typed React component `ActivityFeed` ' +
        'with filtering, search, relative timestamps, and a copyable CLI snippet. ' +
        'Requirements: (1) include a template literal formatting `Event ${item.id}: ${item.title}`, ' +
        '(2) include a help string containing literal backticks like ``werk logs --id ${item.id}``, ' +
        '(3) include a regex `/^[a-z0-9_-]+$/i` for tag validation, and ' +
        '(4) verify the file parses cleanly with Node (e.g. via `node --experimental-strip-types` or a quick syntax check).',
    ],
    setup(dir) {
      writeFiles(dir, {
        'package.json': JSON.stringify({name: 'ui-eval', type: 'module'}),
      });
    },
    verify({dir}) {
      const target = path.join(dir, 'src/components/ActivityFeed.tsx');
      const errs: string[] = [];
      if (!existsSync(target)) return ['ActivityFeed.tsx was not created'];
      const src = readFileSync(target, 'utf8');
      if (src.length < 4000)
        errs.push(`file too small (${src.length} chars < 4000)`);
      if (!src.includes('ActivityFeed')) errs.push('missing ActivityFeed');
      if (!/Event \$\{/.test(src)) errs.push('missing Event template literal');
      if (!src.includes('werk logs --id'))
        errs.push('missing werk logs snippet');
      if (!src.includes('^[a-z0-9_-]+$')) errs.push('missing tag regex');

      return errs;
    },
  });

  // 6. Speculative batch reads where 4 of 6 files do not exist (ENOENT handling)
  cases.push({
    id: 'speculative-batch-reads',
    category: 'optional-batch-reads',
    prompts: [
      'Check these 6 candidate config paths in a single batched run_script call (some do not exist): ' +
        '`config/base.json`, `config/staging.json`, `config/prod.json`, `.app/local.json`, `.app/overrides.json`, and `config/secrets.json`. ' +
        'Merge whichever JSON files exist (in that order, later overrides earlier) and report the effective `timeoutMs`, `region`, and `features` list.',
    ],
    setup(dir) {
      writeFiles(dir, {
        'config/prod.json': JSON.stringify(
          {
            timeoutMs: 15000,
            region: 'eu-central-1',
            features: ['sync-v2', 'audit-log'],
          },
          null,
          2,
        ),
        '.app/overrides.json': JSON.stringify(
          {
            timeoutMs: 22500,
            features: ['sync-v2', 'audit-log', 'fast-index'],
          },
          null,
          2,
        ),
      });
    },
    verify({turnAnswers}) {
      const a = turnAnswers[0] ?? '';
      const errs: string[] = [];
      if (!/22,?500/.test(a)) errs.push('missing merged timeoutMs 22500');
      if (!/eu-central-1/.test(a)) errs.push('missing region eu-central-1');
      if (!/fast-index/.test(a)) errs.push('missing feature fast-index');

      return errs;
    },
  });

  // 7. VM Node globals (Buffer, URL, URLSearchParams, TextEncoder) inside run_script
  cases.push({
    id: 'vm-node-globals-transform',
    category: 'vm-globals',
    prompts: [
      'Read `data/webhook.txt` (a base64-encoded URL), decode it using JavaScript inside `run_script` ' +
        '(do NOT shell out to base64/node/python), parse its query parameters with `URL`/`URLSearchParams`, ' +
        'and write `out/parsed.json` with `{host, tenant, tier, retries, sig}` (retries as a number).',
    ],
    setup(dir) {
      const url =
        'https://hooks.n8n-werk.dev/v2/ingest?tenant=acme_corp&tier=enterprise&retries=7&sig=sha256_99f1ab';

      const b64 = Buffer.from(url, 'utf8').toString('base64');
      writeFiles(dir, {'data/webhook.txt': b64 + '\n'});
    },
    verify({dir}) {
      const p = path.join(dir, 'out/parsed.json');
      if (!existsSync(p)) return ['out/parsed.json not created'];

      try {
        const j = JSON.parse(readFileSync(p, 'utf8')) as Record<
          string,
          unknown
        >;

        const errs: string[] = [];
        if (j.host !== 'hooks.n8n-werk.dev')
          errs.push(`wrong host: ${String(j.host)}`);
        if (j.tenant !== 'acme_corp')
          errs.push(`wrong tenant: ${String(j.tenant)}`);
        if (j.tier !== 'enterprise') errs.push(`wrong tier: ${String(j.tier)}`);
        if (j.retries !== 7) errs.push(`wrong retries: ${String(j.retries)}`);
        if (j.sig !== 'sha256_99f1ab') errs.push(`wrong sig: ${String(j.sig)}`);

        return errs;
      } catch (e) {
        return [`invalid JSON: ${String(e)}`];
      }
    },
  });

  // 8. Multi-file coordinated edit + tricky whitespace + real node test verification
  cases.push({
    id: 'multi-file-edit-and-recover',
    category: 'multi-file-edit',
    prompts: [
      'Rename `ProjectQuota` to `WorkspaceQuota` across `src/types.ts`, `src/defaults.ts`, `src/service.ts`, and `test.mjs`. ' +
        'Also change `defaultLimit` from `50` to `120` in `src/defaults.ts` (note: it uses tab indentation) ' +
        'and update `test.mjs` to expect `120`. Run `node test.mjs` to verify everything passes.',
    ],
    setup(dir) {
      writeFiles(dir, {
        'package.json': JSON.stringify({name: 'quota-eval', type: 'module'}),
        'src/types.ts': [
          'export interface ProjectQuota {',
          '  workspaceId: string;',
          '  limit: number;',
          '}',
          '',
        ].join('\n'),
        'src/defaults.ts': [
          'import type {ProjectQuota} from "./types.ts";',
          '',
          'export const defaultLimit = 50;',
          '',
          'export function makeDefaultQuota(workspaceId: string): ProjectQuota {',
          '\treturn {',
          '\t\tworkspaceId,',
          '\t\tlimit: defaultLimit,',
          '\t};',
          '}',
          '',
        ].join('\n'),
        'src/service.ts': [
          'import {makeDefaultQuota} from "./defaults.ts";',
          'import type {ProjectQuota} from "./types.ts";',
          '',
          'export function getQuota(id: string): ProjectQuota {',
          '  return makeDefaultQuota(id);',
          '}',
          '',
        ].join('\n'),
        'test.mjs': [
          'import assert from "node:assert/strict";',
          'import {readFileSync} from "node:fs";',
          'import {getQuota} from "./src/service.ts";',
          '',
          'const q = getQuota("ws_1");',
          'assert.equal(q.limit, 50);',
          'for (const f of ["src/types.ts", "src/defaults.ts", "src/service.ts"]) {',
          '  const s = readFileSync(f, "utf8");',
          '  assert.ok(s.includes("ProjectQuota"), f + " missing type");',
          '}',
          'console.log("ALL_QUOTA_TESTS_PASSED");',
          '',
        ].join('\n'),
      });
    },
    verify({dir}) {
      const errs: string[] = [];

      for (const f of ['src/types.ts', 'src/defaults.ts', 'src/service.ts']) {
        const s = readFileSync(path.join(dir, f), 'utf8');
        if (s.includes('ProjectQuota'))
          errs.push(`${f} still has ProjectQuota`);
        if (!s.includes('WorkspaceQuota'))
          errs.push(`${f} missing WorkspaceQuota`);
      }

      try {
        const out = execFileSync(
          process.execPath,
          ['--experimental-strip-types', 'test.mjs'],
          {cwd: dir, encoding: 'utf8'},
        );

        if (!out.includes('ALL_QUOTA_TESTS_PASSED'))
          errs.push('test.mjs did not print pass marker');
      } catch (e) {
        errs.push(`test.mjs failed: ${String(e)}`);
      }

      return errs;
    },
  });

  // 9. Multi-turn MCP pagination + `state` reuse (Turn 2 should NOT re-fetch all 5 pages)
  cases.push({
    id: 'mcp-paginate-filter-state',
    category: 'mcp-state-reuse',
    prompts: [
      'Use the `metrics` MCP tool `list_events` to fetch all pages of events, keep the fetched events in `state`, ' +
        'and report the top 2 failing services (`status === "error"`) with their exact error counts.',
      'Using the events you already stored in `state` (do NOT re-fetch from `metrics`), ' +
        'compute the exact p95 latency (nearest-rank: `sorted[Math.ceil(0.95 * n) - 1]`) in ms for the `billing` service across all its events.',
    ],
    setup() {
      // Deterministic 250 events across 5 pages (50 per page)
      const services = ['billing', 'auth', 'sync', 'search', 'notify'];
      const all: Array<{
        id: string;
        service: string;
        status: 'ok' | 'error';
        latencyMs: number;
      }> = [];

      for (let i = 0; i < 250; i++) {
        const service = services[i % services.length]!;
        // Deterministic error counts:
        // billing: 20 errors (idx 0,5,10..95 -> 20)
        // sync: 14 errors
        // auth: 7 errors
        // search: 3 errors
        // notify: 1 error
        const idxInService = Math.floor(i / 5);
        const errorLimit =
          service === 'billing'
            ? 20
            : service === 'sync'
              ? 14
              : service === 'auth'
                ? 7
                : service === 'search'
                  ? 3
                  : 1;

        const status = idxInService < errorLimit ? 'error' : 'ok';
        // For billing (50 events, idxInService 0..49): latencies are 100 + idxInService * 10
        // Sorted: 100, 110, ..., 590. Math.ceil(0.95 * 50) - 1 = 48 - 1 = 47 => 100 + 47*10 = 570
        const latencyMs =
          service === 'billing' ? 100 + idxInService * 10 : 50 + idxInService;

        all.push({id: `ev_${i}`, service, status, latencyMs});
      }

      let calls = 0;
      const ns: ToolNamespace = {
        name: 'metrics',
        summary: 'Service telemetry events',
        tools: {
          list_events: toolFromDef({
            description:
              'List telemetry events paginated by cursor (0, 50, 100, 150, 200). Returns {events, nextCursor}.',
            readOnly: true,
            schema: z.object({
              cursor: z.number().int().min(0).optional(),
            }),
            async run({cursor = 0}) {
              calls++;
              const slice = all.slice(cursor, cursor + 50);
              const nextCursor = cursor + 50 < all.length ? cursor + 50 : null;

              return ok(
                JSON.stringify({events: slice, nextCursor}),
                `Listed ${slice.length} events`,
              );
            },
          }),
        },
      };

      return {namespaces: [ns], getMcpCalls: () => calls};
    },
    verify({turnAnswers, mcpCallsByTurn}) {
      const a1 = turnAnswers[0] ?? '';
      const a2 = turnAnswers[1] ?? '';
      const errs: string[] = [];
      if (!/billing/i.test(a1) || !/\b20\b/.test(a1))
        errs.push('Turn 1 missing billing=20');
      if (!/sync/i.test(a1) || !/\b14\b/.test(a1))
        errs.push('Turn 1 missing sync=14');
      if (!/\b570\b/.test(a2)) errs.push('Turn 2 missing billing p95=570');
      if ((mcpCallsByTurn[1] ?? 0) > 0)
        errs.push(
          `Turn 2 re-fetched MCP (${mcpCallsByTurn[1]} calls instead of using state)`,
        );

      return errs;
    },
  });

  // 10. Regex metacharacters in fs.search + absent symbol without TypeError/rg crash
  cases.push({
    id: 'regex-special-chars-search',
    category: 'search-ergonomics',
    prompts: [
      'Search `src/` for three exact literal code snippets: ' +
        '(1) `new Bots(`, (2) `items[0]?.meta`, and (3) `legacyFallbackHandler(`. ' +
        'Report every matching file and line number for the first two, and confirm whether the third exists anywhere.',
    ],
    setup(dir) {
      writeFiles(dir, {
        'src/a.ts':
          'export const a = 1;\nexport const b = new Bots({id: "x"});\n',
        'src/b.ts':
          'export function read(items: any[]) {\n  return items[0]?.meta ?? null;\n}\n',
        'src/c.ts':
          'export const c = new Bots({id: "y"});\nexport const m = items[0]?.meta;\n',
        'src/d.ts': 'export const d = "no matches here";\n',
      });
    },
    verify({turnAnswers}) {
      const a = turnAnswers[0] ?? '';
      const errs: string[] = [];
      if (!a.includes('src/a.ts')) errs.push('missing src/a.ts');
      if (!a.includes('src/b.ts')) errs.push('missing src/b.ts');
      if (!a.includes('src/c.ts')) errs.push('missing src/c.ts');
      if (
        !/not|no |none|absent|does not exist|0 matches|0 occurrences/i.test(a)
      )
        errs.push('did not confirm legacyFallbackHandler( is absent');

      return errs;
    },
  });

  return cases;
}

type ErrorKind =
  | 'SyntaxError'
  | 'ReferenceError'
  | 'TypeError'
  | 'FileNotFound'
  | 'Timeout'
  | 'McpError'
  | 'ScriptThrow';

function classifyError(output: string): ErrorKind {
  if (/SyntaxError:/i.test(output)) return 'SyntaxError';
  if (/ReferenceError:/i.test(output)) return 'ReferenceError';
  if (/TypeError:/i.test(output)) return 'TypeError';
  if (/ENOENT|No such file|not found/i.test(output)) return 'FileNotFound';
  if (/timed out|timeout_ms/i.test(output)) return 'Timeout';
  if (/MCP|mcp/i.test(output)) return 'McpError';

  return 'ScriptThrow';
}

interface CaseMetrics {
  id: string;
  category: string;
  passed: boolean;
  failures: string[];
  steps: number;
  toolCalls: number;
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
  outputTokens: number;
  latencyMs: number;
}

async function runCase(
  c: ScriptEvalCase,
  model: LanguageModel,
): Promise<CaseMetrics> {
  const dir = mkdtempSync(path.join(tmpdir(), 'sm-eval-'));
  const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
  const setupRes = c.setup(dir) ?? {};
  const namespaces = setupRes.namespaces ?? [];
  const getMcpCalls = setupRes.getMcpCalls ?? (() => 0);

  const memoryProvider = c.memoryEntries?.length
    ? memoryTools({
        store: {
          find: async ({scopes}: {scopes: MemoryScope[]}) =>
            c.memoryEntries!.filter(e =>
              scopes.some(s => s.kind === e.scope.kind),
            ),
          scopes: async () => [],
          watch: () => () => {},
        } as unknown as MemoryStore,
        threadId: `eval-${c.id}`,
        project: REPO_SCOPE,
        strength: () => ({}),
      })
    : undefined;

  let steps = 0;
  let toolCalls = 0;
  let scriptCalls = 0;
  let singleOpCalls = 0;
  let scriptErrors = 0;
  const errorKinds: Record<string, number> = {};
  let memoryPauses = 0;
  let failedEdits = 0;
  let spilledOutputs = 0;
  let totalOutputBytes = 0;
  let shForFs = 0;
  let usedState = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  const fileReadCounts = new Map<string, number>();
  const callInputs = new Map<string, {tool: string; code: string}>();
  const turnAnswers: string[] = [];
  const mcpCallsByTurn: number[] = [];
  let currentAnswer = '';

  const session = new Session({
    model,
    policy: 'yolo',
    maxSteps: c.maxSteps ?? 16,
    contextWindow: 200_000,
    watchWorkspace: false,
    sandbox,
    loadTools: async () => {
      const base = await harnessTools({
        skills: {projectDirs: [dir], home: dir, appDir: dir},
        services: namespaces.length
          ? {
              provider: {tools: {}, deferred: namespaces},
              namespaces,
            }
          : undefined,
      });

      return memoryProvider ? mergeProviders(base, await memoryProvider) : base;
    },
    onEvent: (ev: CoreEvent) => {
      if (ev.type === 'tool.started') {
        const inp = (ev.input ?? {}) as Record<string, unknown>;
        const code = typeof inp.code === 'string' ? inp.code : '';
        callInputs.set(ev.callId, {tool: ev.tool, code});

        if (ev.tool === 'run_script' && code) {
          if (/\bstate\./.test(code) || /\bstate\[/.test(code)) usedState++;

          if (
            /sh\s*\([^)]*\b(?:cat|head|tail|sed|awk|rg|grep|python3?\s+-c|node\s+-e)\b/.test(
              code,
            )
          ) {
            shForFs++;
          }

          // Count fs.read("path") calls to detect redundant reads
          for (const m of code.matchAll(
            /fs\.read\s*\(\s*['"`]([^'"`]+)['"`]/g,
          )) {
            const p = m[1]!;
            fileReadCounts.set(p, (fileReadCounts.get(p) ?? 0) + 1);
          }
        }
      } else if (ev.type === 'tool.finished') {
        toolCalls++;
        const started = callInputs.get(ev.callId);
        const out = String(ev.output ?? '');
        totalOutputBytes += out.length;

        if (
          /All of it is saved at|The full output is \d+ characters|output saved to|Full output saved/i.test(
            out,
          )
        ) {
          spilledOutputs++;
        }

        if (started?.tool === 'run_script') {
          scriptCalls++;

          if (/Action paused before execution/.test(out)) {
            memoryPauses++;
          } else if (!ev.ok) {
            scriptErrors++;
            const k = classifyError(out);
            errorKinds[k] = (errorKinds[k] ?? 0) + 1;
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

              if (parsed.meta?.calls === 1) singleOpCalls++;

              if (typeof parsed.meta?.failedEditsCount === 'number') {
                failedEdits += parsed.meta.failedEditsCount;
              } else if (Array.isArray(parsed.failedEdits)) {
                failedEdits += parsed.failedEdits.length;
              }
            } catch {
              // non-JSON output
            }
          }
        }

        if (process.argv.includes('--verbose')) {
          console.log(
            `  [${c.id}] ${started?.tool ?? '?'} ok=${ev.ok} bytes=${out.length} ${out.slice(0, 220).replace(/\n/g, ' ')}`,
          );
        }
      } else if (ev.type === 'context.updated') {
        steps++;
      } else if (ev.type === 'assistant.delta') {
        currentAnswer += ev.text;
      } else if (ev.type === 'turn.finished') {
        inputTokens += ev.usage.inputTokens;
        outputTokens += ev.usage.outputTokens;
      }
    },
  });

  const t0 = performance.now();
  let failures: string[] = [];

  try {
    let prevMcp = 0;

    for (const prompt of c.prompts) {
      currentAnswer = '';
      await session.handle({type: 'session.message', text: prompt});
      await session.settled();
      turnAnswers.push(currentAnswer);
      const nowMcp = getMcpCalls();
      mcpCallsByTurn.push(nowMcp - prevMcp);
      prevMcp = nowMcp;
    }

    failures = c.verify({
      dir,
      turnAnswers,
      turnTelemetry: mcpCallsByTurn.map((m, i) => ({
        turnIndex: i,
        mcpCalls: m,
      })),
      mcpCallsTotal: getMcpCalls(),
      mcpCallsByTurn,
    });
  } catch (err) {
    failures = [`runtime crash: ${String(err)}`];
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }

  const latencyMs = Math.round(performance.now() - t0);
  let redundantReads = 0;

  for (const count of fileReadCounts.values()) {
    if (count > 1) redundantReads += count - 1;
  }

  return {
    id: c.id,
    category: c.category,
    passed: failures.length === 0,
    failures,
    steps,
    toolCalls,
    scriptCalls,
    singleOpCalls,
    scriptErrors,
    errorKinds,
    memoryPauses,
    failedEdits,
    spilledOutputs,
    totalOutputBytes,
    redundantReads,
    shForFs,
    usedState,
    inputTokens,
    outputTokens,
    latencyMs,
  };
}

interface EvalReport {
  label: string;
  model: string;
  timestamp: string;
  passed: number;
  total: number;
  passRate: number;
  totals: {
    steps: number;
    scriptCalls: number;
    singleOpCalls: number;
    scriptErrors: number;
    memoryPauses: number;
    failedEdits: number;
    spilledOutputs: number;
    totalOutputBytes: number;
    redundantReads: number;
    shForFs: number;
    inputTokens: number;
    outputTokens: number;
    avgLatencyMs: number;
  };
  results: CaseMetrics[];
}

function printComparison(base: EvalReport, curr: EvalReport) {
  const fmt = (name: string, a: number, b: number, lowerIsBetter = true) => {
    const diff = b - a;
    const sign = diff > 0 ? '+' : '';
    const pct = a > 0 ? ` (${sign}${((diff / a) * 100).toFixed(0)}%)` : '';
    const icon =
      diff === 0 ? '=' : diff < 0 === lowerIsBetter ? 'BETTER' : 'WORSE';

    console.log(
      `  ${name.padEnd(20)} ${String(a).padStart(9)} -> ${String(b).padStart(9)}  ${(sign + diff + pct).padEnd(18)} [${icon}]`,
    );
  };

  console.log(`\n=== COMPARISON: ${base.label} -> ${curr.label} ===`);
  fmt('Pass rate (%)', base.passRate, curr.passRate, false);
  fmt('Script calls', base.totals.scriptCalls, curr.totals.scriptCalls);
  fmt('Single-op calls', base.totals.singleOpCalls, curr.totals.singleOpCalls);
  fmt('Script errors', base.totals.scriptErrors, curr.totals.scriptErrors);
  fmt('Memory pauses', base.totals.memoryPauses, curr.totals.memoryPauses);
  fmt('Failed edits', base.totals.failedEdits, curr.totals.failedEdits);
  fmt(
    'Spilled outputs',
    base.totals.spilledOutputs,
    curr.totals.spilledOutputs,
  );

  fmt(
    'Output bytes',
    base.totals.totalOutputBytes,
    curr.totals.totalOutputBytes,
  );

  fmt(
    'Redundant reads',
    base.totals.redundantReads,
    curr.totals.redundantReads,
  );

  fmt('sh-for-fs', base.totals.shForFs, curr.totals.shForFs);
  fmt('Input tokens', base.totals.inputTokens, curr.totals.inputTokens);
  fmt('Avg latency (ms)', base.totals.avgLatencyMs, curr.totals.avgLatencyMs);
}

async function main() {
  const args = process.argv.slice(2);

  const flag = (name: string, fallback?: string) => {
    const idx = args.indexOf(`--${name}`);

    return idx >= 0 ? args[idx + 1] : fallback;
  };

  const label = flag('label', 'run')!;
  const modelSpec = flag('model', 'claude-sonnet-4-6')!;
  const savePath = flag('save');
  const comparePath = flag('compare');
  const filter = flag('filter');
  const concurrency = Math.max(1, Number(flag('concurrency', '5')));

  const model = getModel(modelSpec);
  const allCases = buildCases().filter(c => !filter || c.id.includes(filter));

  console.log(
    `Running ${allCases.length} script-mode evals [${label}] on ${modelSpec} (concurrency=${concurrency})...\n`,
  );

  const results: CaseMetrics[] = Array.from({length: allCases.length});
  let next = 0;

  async function worker() {
    while (next < allCases.length) {
      const i = next++;
      const c = allCases[i]!;
      const res = await runCase(c, model);
      results[i] = res;
      const mark = res.passed ? 'PASS' : 'FAIL';
      const errSummary = Object.entries(res.errorKinds)
        .map(([k, v]) => `${k}:${v}`)
        .join(',');

      console.log(
        `[${mark}] ${res.id.padEnd(28)} rs=${String(res.scriptCalls).padStart(2)} 1op=${res.singleOpCalls} err=${res.scriptErrors}${errSummary ? `(${errSummary})` : ''} mp=${res.memoryPauses} fe=${res.failedEdits} sp=${res.spilledOutputs} kb=${(res.totalOutputBytes / 1024).toFixed(1)} rr=${res.redundantReads} shFs=${res.shForFs} ${res.latencyMs}ms${res.failures.length ? ' | ' + res.failures.join('; ') : ''}`,
      );
    }
  }

  await Promise.all(
    Array.from({length: Math.min(concurrency, allCases.length)}, worker),
  );

  const sum = (fn: (r: CaseMetrics) => number) =>
    results.reduce((acc, r) => acc + fn(r), 0);

  const passed = results.filter(r => r.passed).length;

  const report: EvalReport = {
    label,
    model: modelSpec,
    timestamp: new Date().toISOString(),
    passed,
    total: results.length,
    passRate: +((passed / Math.max(1, results.length)) * 100).toFixed(1),
    totals: {
      steps: sum(r => r.steps),
      scriptCalls: sum(r => r.scriptCalls),
      singleOpCalls: sum(r => r.singleOpCalls),
      scriptErrors: sum(r => r.scriptErrors),
      memoryPauses: sum(r => r.memoryPauses),
      failedEdits: sum(r => r.failedEdits),
      spilledOutputs: sum(r => r.spilledOutputs),
      totalOutputBytes: sum(r => r.totalOutputBytes),
      redundantReads: sum(r => r.redundantReads),
      shForFs: sum(r => r.shForFs),
      inputTokens: sum(r => r.inputTokens),
      outputTokens: sum(r => r.outputTokens),
      avgLatencyMs: Math.round(
        sum(r => r.latencyMs) / Math.max(1, results.length),
      ),
    },
    results,
  };

  console.log(`\n=== SUMMARY [${label}] ===`);
  console.log(
    `Pass: ${report.passed}/${report.total} (${report.passRate}%) | rs=${report.totals.scriptCalls} 1op=${report.totals.singleOpCalls} err=${report.totals.scriptErrors} mp=${report.totals.memoryPauses} fe=${report.totals.failedEdits} sp=${report.totals.spilledOutputs} out=${(report.totals.totalOutputBytes / 1024).toFixed(1)}KB rr=${report.totals.redundantReads} shFs=${report.totals.shForFs} inTok=${report.totals.inputTokens} avgMs=${report.totals.avgLatencyMs}`,
  );

  if (comparePath && existsSync(comparePath)) {
    const base = JSON.parse(readFileSync(comparePath, 'utf8')) as EvalReport;
    printComparison(base, report);
  }

  if (savePath) {
    writeFileSync(savePath, JSON.stringify(report, null, 2));
    console.log(`Saved to ${savePath}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
