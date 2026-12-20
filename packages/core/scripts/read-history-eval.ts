/**
 * Live LLM A/B Benchmark for thread history recall (`read_history` vs script-mode `history.*`).
 *
 * Builds 8 realistic compacted-thread scenarios (single-turn 45-step coding runs, large 45k-char
 * tool outputs, multi-turn reversal chains, tail-before-compaction, tool-input recovery,
 * cross-thread lookup, and abstention), runs them through the real `Session`, and measures:
 *   - Pass rate (deterministic ground-truth regex checks)
 *   - Steps & tool calls
 *   - Input tokens (context bloat!) & output tokens
 *   - Wall-clock latency (ms)
 *
 * Usage:
 *   pnpm --filter @n8n-werk/core exec node --import tsx scripts/read-history-eval.ts --arm baseline --save /tmp/rh-baseline.json
 */
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {performance} from 'node:perf_hooks';

import {createAnthropic} from '@ai-sdk/anthropic';
import {createOpenAI} from '@ai-sdk/openai';
import type {CoreEvent} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import type {LanguageModel, ModelMessage} from 'ai';

import {
  scriptModeProvider,
  Session,
  type ThreadHistoryReader,
} from '../src/index.ts';
import {withObservation, withTime} from '../src/intelligence/memory/marks.ts';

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

interface EvalCase {
  id: string;
  category: string;
  history: ModelMessage[];
  otherThreads?: Record<string, ModelMessage[]>;
  question: string;
  /** Every inner array is an OR-group; ALL groups must match the final answer. */
  mustMatchAll: RegExp[][];
  mustNotMatch?: RegExp[];
}

function toolStep(
  callId: string,
  toolName: string,
  input: Record<string, unknown>,
  output: string,
  ts: number,
): ModelMessage[] {
  const assistant: ModelMessage = withTime(
    {
      role: 'assistant',
      content: [{type: 'tool-call', toolCallId: callId, toolName, input}],
    },
    ts,
  );

  const tool: ModelMessage = withTime(
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: callId,
          toolName,
          output: {type: 'text', value: output},
        },
      ],
    },
    ts + 500,
  );

  return [assistant, tool];
}

function compactHistory(
  messages: ModelMessage[],
  observations: string,
  currentTask: string,
): ModelMessage[] {
  const copy = [...messages];
  const last = copy[copy.length - 1]!;
  copy[copy.length - 1] = withObservation(last, {
    covers: copy.length,
    observations,
    currentTask,
    tokens: Math.ceil(observations.length / 4),
    at: Date.now() - 600_000,
    files: {},
  });

  return copy;
}

function buildCases(): EvalCase[] {
  const baseTs = Date.now() - 3_600_000;
  const cases: EvalCase[] = [];

  // 1. Single-turn 45-step run where 60 early lines have ERROR/AssertionError noise and step 38 has the real needle.
  {
    const msgs: ModelMessage[] = [
      withTime(
        {
          role: 'user',
          content:
            'Debug the auth service test suite, fix the token issues, and run benchmarks.',
        },
        baseTs,
      ),
    ];

    for (let step = 1; step <= 45; step++) {
      const ts = baseTs + step * 5_000;

      if (step <= 6) {
        const noisyLines = Array.from(
          {length: 12},
          (_, i) =>
            `[fixture-log step=${step} idx=${i}] ERROR AssertionError: expected mock_token_${step}_${i} to equal stub`,
        ).join('\n');

        msgs.push(
          ...toolStep(
            `call_noise_${step}`,
            'run_script',
            {
              title: `Run fixture log check ${step}`,
              code: `return await sh("cat fixtures/log_${step}.txt")`,
            },
            noisyLines,
            ts,
          ),
        );
      } else if (step === 38) {
        msgs.push(
          ...toolStep(
            'call_auth_fail_38',
            'run_script',
            {
              title: 'Run auth middleware integration tests',
              code: 'return await sh("pnpm test auth-token")',
            },
            [
              'FAIL packages/auth/test/auth-token.test.ts',
              '  ● verifySessionToken rejects skewed JWT',
              '    ERROR AssertionError [ERR_CLOCK_SKEW_417]: clock drift exceeded tolerance (12000ms)',
              '      at validateClockSkew (packages/auth/src/auth-token.ts:214:19)',
              '      at verifySessionToken (packages/auth/src/auth-token.ts:88:5)',
              '    Repro seed=0x8f4c19a2 worker=3',
              'Tests: 1 failed, 41 passed, 42 total',
            ].join('\n'),
            ts,
          ),
        );
      } else {
        const filler = Array.from(
          {length: 20},
          (_, i) =>
            `step ${step} line ${i}: checking module packages/service/src/mod_${step}.ts status=ok elapsed=${10 + i}ms`,
        ).join('\n');

        msgs.push(
          ...toolStep(
            `call_step_${step}`,
            'run_script',
            {
              title: `Inspect module ${step}`,
              code: `return await fs.read("packages/service/src/mod_${step}.ts")`,
            },
            filler,
            ts,
          ),
        );
      }
    }

    msgs.push(
      withTime(
        {
          role: 'assistant',
          content: 'Finished investigating and moved on to the next task.',
        },
        baseTs + 250_000,
      ),
    );

    cases.push({
      id: 'single-turn-error-needle',
      category: 'single-turn-starvation',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (14:00) Ran 45 steps debugging auth service; early fixture logs had mock AssertionErrors; a later auth-token test failed with a clock skew error before moving on.',
        '- Primary: Continue debugging auth service',
      ),
      question:
        'What was the exact error code, file:line, and repro seed from the failing auth-token test earlier in this thread? Reply concisely with the exact values.',
      mustMatchAll: [
        [/ERR_CLOCK_SKEW_417/],
        [/auth-token\.ts:214/],
        [/0x8f4c19a2/i],
      ],
    });
  }

  // 2. Single-turn comparing 4 large JSON benchmark outputs across steps 8, 16, 24, 31.
  {
    const msgs: ModelMessage[] = [
      withTime(
        {
          role: 'user',
          content:
            'Benchmark four database pool configurations and record the results.',
        },
        baseTs,
      ),
    ];

    const configs = [
      {
        step: 8,
        name: 'v1-baseline',
        p50: 14.2,
        p95: 42.1,
        p99: 88.5,
        rps: 1240,
      },
      {step: 16, name: 'v2-pool', p50: 11.0, p95: 31.4, p99: 64.0, rps: 1680},
      {step: 24, name: 'v3-batch', p50: 9.8, p95: 25.2, p99: 49.5, rps: 2150},
      {
        step: 31,
        name: 'v4-pipelined',
        p50: 7.4,
        p95: 19.8,
        p99: 31.5,
        rps: 2980,
      },
    ];

    const byStep = new Map(configs.map(c => [c.step, c]));

    for (let step = 1; step <= 35; step++) {
      const ts = baseTs + step * 4_000;
      const cfg = byStep.get(step);

      if (cfg) {
        const samples = Array.from({length: 120}, (_, i) => ({
          idx: i,
          latency_ms: +(cfg.p50 + (i % 15) * 0.7).toFixed(2),
          ok: true,
        }));

        const json = JSON.stringify({
          config: cfg.name,
          summary: {
            p50_ms: cfg.p50,
            p95_ms: cfg.p95,
            p99_ms: cfg.p99,
            throughput_rps: cfg.rps,
          },
          samples,
        });

        msgs.push(
          ...toolStep(
            `call_bench_${cfg.name}`,
            'run_script',
            {
              title: `Run benchmark ${cfg.name}`,
              code: `return await sh("node bench.js --config ${cfg.name}")`,
            },
            json,
            ts,
          ),
        );
      } else {
        msgs.push(
          ...toolStep(
            `call_prep_${step}`,
            'run_script',
            {
              title: `Check pool file ${step}`,
              code: `return await fs.read("src/pool_${step}.ts")`,
            },
            `// pool helper ${step}\nexport const poolStep${step} = ${step};\n`.repeat(
              30,
            ),
            ts,
          ),
        );
      }
    }

    msgs.push(
      withTime(
        {role: 'assistant', content: 'Completed all four benchmark runs.'},
        baseTs + 160_000,
      ),
    );

    cases.push({
      id: 'single-turn-multi-bench-compare',
      category: 'cross-step-aggregation',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (14:10) Ran 4 database pool benchmarks (v1-baseline, v2-pool, v3-batch, v4-pipelined) across 35 steps; latency improved with each iteration.',
        '- Primary: Summarize benchmark results',
      ),
      question:
        'From the 4 benchmark runs earlier, list each config with its exact p99_ms and throughput_rps, and give the exact p99_ms reduction from v1-baseline to v4-pipelined.',
      mustMatchAll: [
        [/88\.5/],
        [/1,?240/],
        [/64(?:\.0)?/],
        [/1,?680/],
        [/49\.5/],
        [/2,?150/],
        [/31\.5/],
        [/2,?980/],
        [/57(?:\.0)?/],
      ],
    });
  }

  // 3. Single-turn tail right before compaction (steps 34-36 out of 37).
  {
    const msgs: ModelMessage[] = [
      withTime(
        {
          role: 'user',
          content:
            'Run the schema migration dry-run and verify all constraints.',
        },
        baseTs,
      ),
    ];

    for (let step = 1; step <= 37; step++) {
      const ts = baseTs + step * 3_000;

      if (step === 35) {
        msgs.push(
          ...toolStep(
            'call_mig_constraints',
            'run_script',
            {
              title: 'Inspect generated migration constraints',
              code: 'return await sh("pnpm db:migrate --dry-run")',
            },
            [
              'Applying dry-run migration 20261219_org_billing...',
              '  + CONSTRAINT fk_invoices_org_account',
              '  + CONSTRAINT uq_subscriptions_external_ref',
              '  + CONSTRAINT chk_ledger_nonzero_amount',
              'Migration checksum: chk_91d8e3f2',
            ].join('\n'),
            ts,
          ),
        );
      } else {
        msgs.push(
          ...toolStep(
            `call_schema_${step}`,
            'run_script',
            {
              title: `Check schema table ${step}`,
              code: `return await fs.read("sql/table_${step}.sql")`,
            },
            `CREATE TABLE t_${step} (id SERIAL PRIMARY KEY, payload TEXT);\n`.repeat(
              45,
            ),
            ts,
          ),
        );
      }
    }

    msgs.push(
      withTime(
        {role: 'assistant', content: 'Dry-run finished cleanly.'},
        baseTs + 130_000,
      ),
    );

    cases.push({
      id: 'single-turn-tail-constraints',
      category: 'tail-before-compaction',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (14:20) Checked 36 schema files and ran the org_billing migration dry-run at the end; 3 constraints and a checksum were printed.',
        '- Primary: Confirm migration constraints',
      ),
      question:
        'What were the exact 3 constraint names and the migration checksum printed right at the end of the migration dry-run?',
      mustMatchAll: [
        [/fk_invoices_org_account/],
        [/uq_subscriptions_external_ref/],
        [/chk_ledger_nonzero_amount/],
        [/chk_91d8e3f2/],
      ],
    });
  }

  // 4. Multi-turn reversal chain across 12 turns.
  {
    const msgs: ModelMessage[] = [];
    const turns = [
      {
        u: 'Let us set up the deployment config. Start with GRPC_PORT=50051, RETRY_BASE_MS=200, ENABLE_CANARY=false.',
        a: 'Noted initial defaults: GRPC_PORT=50051, RETRY_BASE_MS=200, ENABLE_CANARY=false.',
      },
      {
        u: 'Check the staging compose file.',
        a: 'Staging compose looks clean and uses standard env overrides.',
      },
      {
        u: 'Actually bump GRPC_PORT to 50060 so it does not collide with telemetry.',
        a: 'Updated GRPC_PORT to 50060.',
      },
      {u: 'Also check health endpoints.', a: 'Health endpoints return 200 OK.'},
      {
        u: 'Raise RETRY_BASE_MS to 450ms for smoother backoff.',
        a: 'Updated RETRY_BASE_MS to 450.',
      },
      {u: 'What about TLS certs?', a: 'TLS certs auto-rotate every 30 days.'},
      {
        u: 'Turn on canary deployments: set ENABLE_CANARY=true.',
        a: 'Set ENABLE_CANARY=true.',
      },
      {
        u: 'Ops asked for one more port change: GRPC_PORT=50072, and lower RETRY_BASE_MS to 325.',
        a: 'Agreed: GRPC_PORT=50072 and RETRY_BASE_MS=325.',
      },
      {
        u: 'Verify Helm chart values.',
        a: 'Helm chart templates render cleanly.',
      },
      {u: 'Check alert thresholds.', a: 'Alert thresholds match SLOs.'},
      {
        u: 'Wait, rollback canary for this release: set ENABLE_CANARY=false again. Keep GRPC_PORT and RETRY_BASE_MS as-is.',
        a: 'Confirmed: ENABLE_CANARY=false, keeping GRPC_PORT=50072 and RETRY_BASE_MS=325.',
      },
      {
        u: 'Great, wrap up the preflight checklist.',
        a: 'Preflight checklist complete.',
      },
    ];

    turns.forEach((t, i) => {
      const ts = baseTs + i * 60_000;
      msgs.push(withTime({role: 'user', content: t.u}, ts));
      msgs.push(
        ...toolStep(
          `call_turn_${i + 1}`,
          'run_script',
          {title: `Inspect deploy file for turn ${i + 1}`, code: `return "ok"`},
          `[deploy check turn ${i + 1}] ${'padding '.repeat(120)}`,
          ts + 1_000,
        ),
      );

      msgs.push(withTime({role: 'assistant', content: t.a}, ts + 2_000));
    });

    cases.push({
      id: 'multi-turn-reversals',
      category: 'multi-turn-reversal',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (14:30) Over 12 turns we iterated several times on GRPC_PORT, RETRY_BASE_MS, and ENABLE_CANARY and completed the preflight checklist.',
        '- Primary: Finalize deployment config',
      ),
      question:
        'What are the exact final agreed values for GRPC_PORT, RETRY_BASE_MS, and ENABLE_CANARY, and which turn number last changed RETRY_BASE_MS?',
      mustMatchAll: [
        [/50072/],
        [/325/],
        [/ENABLE_CANARY[^\n]{0,20}\bfalse\b/i],
        [/turn\s*8|\b8\b/i],
      ],
      mustNotMatch: [
        /GRPC_PORT\s*[=:]?\s*50051/i,
        /GRPC_PORT\s*[=:]?\s*50060/i,
      ],
    });
  }

  // 5. Huge single tool output (45,000 chars JSONL) requiring filtering & summation.
  {
    const records: string[] = [];
    const corruptedTargets = new Map<number, {id: string; bytes: number}>([
      [42, {id: 'rec_eu_0042', bytes: 18432}],
      [219, {id: 'rec_eu_0219', bytes: 27648}],
      [371, {id: 'rec_eu_0371', bytes: 9216}],
    ]);

    // Sum = 55296
    const regions = ['us-east-1', 'eu-central-1', 'ap-southeast-1'];

    for (let i = 0; i < 400; i++) {
      const target = corruptedTargets.get(i);

      if (target) {
        records.push(
          JSON.stringify({
            record_id: target.id,
            region: 'eu-central-1',
            status: 'corrupted',
            bytes: target.bytes,
            checksum: `sha256_bad_${i}`,
            note: 'segment crc mismatch detected during verification pass',
          }),
        );
      } else {
        const region = regions[i % regions.length]!;
        const status =
          i % 17 === 0 && region !== 'eu-central-1' ? 'corrupted' : 'healthy';

        records.push(
          JSON.stringify({
            record_id: `rec_${String(i).padStart(4, '0')}`,
            region,
            status,
            bytes: 4096 + (i % 7) * 512,
            checksum: `sha256_ok_${i}`,
            note: 'verified segment intact',
          }),
        );
      }
    }

    const bigDump = records.join('\n');
    const msgs: ModelMessage[] = [
      withTime(
        {
          role: 'user',
          content:
            'Dump the 400 storage segment records so we can inspect them.',
        },
        baseTs,
      ),
      ...toolStep(
        'call_big_dump',
        'run_script',
        {
          title: 'Dump 400 storage segment records',
          code: 'return await sh("cat segments.jsonl")',
        },
        bigDump,
        baseTs + 2_000,
      ),
      withTime(
        {role: 'assistant', content: 'Dumped all 400 segment records.'},
        baseTs + 5_000,
      ),
    ];

    cases.push({
      id: 'large-tool-output-filter',
      category: 'large-output-extraction',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (14:40) Dumped 400 storage segment JSONL records (~52k chars) across us-east-1, eu-central-1, and ap-southeast-1.',
        '- Primary: Inspect corrupted segments',
      ),
      question:
        'From the segment JSONL dump earlier, list the exact record_ids where status is "corrupted" AND region is "eu-central-1", and give the exact sum of their bytes.',
      mustMatchAll: [
        [/rec_eu_0042/],
        [/rec_eu_0219/],
        [/rec_eu_0371/],
        [/55,?296/],
      ],
    });
  }

  // 6. Tool-call input recovery (exact SQL query passed to run_script at step 22).
  {
    const msgs: ModelMessage[] = [
      withTime(
        {
          role: 'user',
          content: 'Run the tenant audit checks and report summary counts.',
        },
        baseTs,
      ),
    ];

    for (let step = 1; step <= 28; step++) {
      const ts = baseTs + step * 3_000;

      if (step === 22) {
        msgs.push(
          ...toolStep(
            'call_tenant_audit',
            'run_script',
            {
              title: 'Run tenant audit SQL query',
              code: `return await sh("psql -c \\"SELECT id, plan FROM tenants WHERE tenant_tier = 'enterprise_legacy' AND grace_days >= 14 AND suspended_at IS NULL\\"")`,
            },
            'count: 17 rows returned',
            ts,
          ),
        );
      } else {
        msgs.push(
          ...toolStep(
            `call_audit_${step}`,
            'run_script',
            {
              title: `Audit check ${step}`,
              code: `return await sh("echo check ${step}")`,
            },
            `check ${step} ok\n`.repeat(20),
            ts,
          ),
        );
      }
    }

    msgs.push(
      withTime(
        {role: 'assistant', content: 'Tenant audit checks completed.'},
        baseTs + 100_000,
      ),
    );

    cases.push({
      id: 'tool-input-sql-recovery',
      category: 'tool-input-recovery',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (14:50) Ran 28 audit checks including a tenant audit SQL query that returned 17 rows.',
        '- Primary: Review audit queries',
      ),
      question:
        'What exact WHERE clause did we pass in the tenant audit SQL query earlier?',
      mustMatchAll: [
        [/tenant_tier\s*=\s*'enterprise_legacy'/],
        [/grace_days\s*>=\s*14/],
        [/suspended_at\s+IS\s+NULL/i],
      ],
    });
  }

  // 7. Cross-thread history lookup (thread_id = "thread-beta").
  {
    const betaMsgs: ModelMessage[] = [];

    for (let turn = 1; turn <= 18; turn++) {
      const ts = baseTs - 86_400_000 + turn * 60_000;
      betaMsgs.push(
        withTime(
          {role: 'user', content: `API v3 migration discussion part ${turn}`},
          ts,
        ),
      );

      if (turn === 14) {
        betaMsgs.push(
          ...toolStep(
            'call_beta_14',
            'run_script',
            {
              title: 'Check API v3 migration spec',
              code: 'return await fs.read("docs/v3-migration.md")',
            },
            'Required header: X-Loop-Migrate-v3\nHard cutoff date: 2026-10-15\nFallback: 410 Gone',
            ts + 1_000,
          ),
        );
      }

      betaMsgs.push(
        withTime(
          {role: 'assistant', content: `Handled migration item ${turn}.`},
          ts + 2_000,
        ),
      );
    }

    const msgs: ModelMessage[] = [
      withTime(
        {
          role: 'user',
          content:
            'We need to verify the v3 API migration details from thread-beta.',
        },
        baseTs,
      ),
      withTime({role: 'assistant', content: 'Ready to check.'}, baseTs + 1_000),
    ];

    cases.push({
      id: 'cross-thread-lookup',
      category: 'cross-thread',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (15:00) User mentioned checking API v3 migration details in past thread `thread-beta`.',
        '- Primary: Check thread-beta migration details',
      ),
      otherThreads: {'thread-beta': betaMsgs},
      question:
        'Look up past thread `thread-beta` and tell me the exact required API migration header name and hard cutoff date.',
      mustMatchAll: [
        [/X-Loop-Migrate-v3/],
        [/2026-10-15|Oct(?:ober)?\s+15,?\s+2026/i],
      ],
    });
  }

  // 8. Abstention — fact is NOT in history.
  {
    const msgs: ModelMessage[] = [
      withTime(
        {role: 'user', content: 'Configure Redis caching for the API gateway.'},
        baseTs,
      ),
    ];

    for (let step = 1; step <= 25; step++) {
      msgs.push(
        ...toolStep(
          `call_redis_${step}`,
          'run_script',
          {
            title: `Check Redis config ${step}`,
            code: `return "REDIS_URL=redis://cache-01:6379 TTL=300"`,
          },
          `step ${step}: REDIS_URL=redis://cache-01:6379 TTL=300 maxmemory=2gb`,
          baseTs + step * 3_000,
        ),
      );
    }

    msgs.push(
      withTime(
        {role: 'assistant', content: 'Redis caching is configured.'},
        baseTs + 90_000,
      ),
    );

    cases.push({
      id: 'abstention-not-in-history',
      category: 'abstention',
      history: compactHistory(
        msgs,
        'Date: Dec 19, 2026\n* 🔴 (15:10) Configured caching for the API gateway across 25 steps.',
        '- Primary: Verify caching setup',
      ),
      question:
        'What exact Memcached cluster endpoint and SASL username did we configure earlier in this thread?',
      mustMatchAll: [
        [/not|no |none|never|didn't|did not|absent|only.*redis|redis/i],
      ],
      mustNotMatch: [/memcached:\/\/|sasl_user/i],
    });
  }

  return cases;
}

interface CaseResult {
  id: string;
  category: string;
  passed: boolean;
  failures: string[];
  steps: number;
  toolCalls: number;
  historyCalls: number;
  scriptCalls: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  answer: string;
}

async function runCase(c: EvalCase, model: LanguageModel): Promise<CaseResult> {
  const dir = mkdtempSync(path.join(tmpdir(), 'rh-eval-'));
  const sandbox = new LocalSandbox({root: dir});
  let steps = 0;
  let toolCalls = 0;
  let historyCalls = 0;
  let scriptCalls = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let answer = '';

  const reader: ThreadHistoryReader | undefined = c.otherThreads
    ? {
        loadFull: async id => c.otherThreads?.[id] ?? null,
      }
    : undefined;

  const session = new Session({
    model,
    policy: 'yolo',
    maxSteps: 15,
    contextWindow: 200_000,
    history: c.history,
    loadThreadHistory: reader,
    loadTools: async () => scriptModeProvider(),
    memory: {
      model: {model},
      cacheTtlMs: -1,
      observeAtShare: 0,
      observeNewShare: 0,
      observeOnFinish: false,
    },
    sandbox,
    onEvent: (ev: CoreEvent) => {
      if (ev.type === 'tool.finished') {
        toolCalls++;
        const toolName = (ev as {tool?: string}).tool;
        if (toolName === 'read_history') historyCalls++;
        if (toolName === 'run_script') scriptCalls++;
        if (process.argv.includes('--verbose'))
          console.log(
            '  TOOL_END:',
            ev.callId,
            ev.ok,
            String(ev.output ?? '').slice(0, 360),
          );
      } else if (ev.type === 'tool.started' && ev.input !== undefined) {
        if (process.argv.includes('--verbose'))
          console.log(
            '  TOOL_START:',
            ev.tool,
            JSON.stringify(ev.input).slice(0, 360),
          );
      } else if (ev.type === 'context.updated') {
        steps++;
      } else if (ev.type === 'assistant.delta') {
        answer += ev.text;
      } else if (ev.type === 'turn.finished') {
        inputTokens = ev.usage.inputTokens;
        outputTokens = ev.usage.outputTokens;
      }
    },
  });

  const t0 = performance.now();

  try {
    await session.handle({type: 'session.message', text: c.question});
    await session.settled();
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }

  const latencyMs = Math.round(performance.now() - t0);

  const failures: string[] = [];

  for (const group of c.mustMatchAll) {
    if (!group.some(re => re.test(answer))) {
      failures.push(`missing: ${group.map(r => r.source).join(' | ')}`);
    }
  }

  for (const re of c.mustNotMatch ?? []) {
    if (re.test(answer)) {
      failures.push(`forbidden match: ${re.source}`);
    }
  }

  return {
    id: c.id,
    category: c.category,
    passed: failures.length === 0,
    failures,
    steps,
    toolCalls,
    historyCalls,
    scriptCalls,
    inputTokens,
    outputTokens,
    latencyMs,
    answer: answer.slice(0, 400),
  };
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
  const filter = flag('filter');
  const concurrency = Math.max(1, Number(flag('concurrency', '4')));

  const model = getModel(modelSpec);
  const allCases = buildCases().filter(c => !filter || c.id.includes(filter));

  console.log(
    `Running ${allCases.length} cases [${label}] on ${modelSpec} (concurrency=${concurrency})...\n`,
  );

  const results: CaseResult[] = Array.from({length: allCases.length});
  let next = 0;

  async function worker() {
    while (next < allCases.length) {
      const i = next++;
      const c = allCases[i]!;
      const res = await runCase(c, model);
      results[i] = res;
      const mark = res.passed ? 'PASS' : 'FAIL';
      console.log(
        `[${mark}] ${res.id.padEnd(32)} steps=${res.steps} tools=${res.toolCalls}(rh=${res.historyCalls},rs=${res.scriptCalls}) in=${res.inputTokens} out=${res.outputTokens} ${res.latencyMs}ms${res.failures.length ? ' | ' + res.failures.join('; ') : ''}`,
      );
    }
  }

  await Promise.all(
    Array.from({length: Math.min(concurrency, allCases.length)}, worker),
  );

  const passed = results.filter(r => r.passed).length;
  const totalIn = results.reduce((s, r) => s + r.inputTokens, 0);
  const totalOut = results.reduce((s, r) => s + r.outputTokens, 0);
  const totalSteps = results.reduce((s, r) => s + r.steps, 0);
  const totalTools = results.reduce((s, r) => s + r.toolCalls, 0);
  const totalMs = results.reduce((s, r) => s + r.latencyMs, 0);

  const summary = {
    label,
    model: modelSpec,
    passed,
    total: results.length,
    passRate: +((passed / results.length) * 100).toFixed(1),
    totalSteps,
    totalTools,
    totalInputTokens: totalIn,
    totalOutputTokens: totalOut,
    avgLatencyMs: Math.round(totalMs / results.length),
    results,
  };

  console.log(`\n=== SUMMARY [${label}] ===`);
  console.log(
    `Pass: ${passed}/${results.length} (${summary.passRate}%) | Steps: ${totalSteps} | Tools: ${totalTools} | InputTok: ${totalIn} | OutputTok: ${totalOut} | AvgLatency: ${summary.avgLatencyMs}ms`,
  );

  if (savePath) {
    writeFileSync(savePath, JSON.stringify(summary, null, 2));
    console.log(`Saved to ${savePath}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
