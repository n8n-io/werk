import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';

import {z} from 'zod';

import {
  ok,
  toolFromDef,
} from '../../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../../src/control/capabilities/tools/tool-catalog.ts';
import {
  buildGradeResult,
  createTempWorkspace,
  initGitRepo,
  removeTempWorkspace,
  startLocalHttpServer,
  writeFiles,
} from '../fixtures.ts';
import type {SuiteCaseDefinition} from '../types.ts';

/**
 * S1: Release trigger & verification (modeled on threads #24 and #43).
 * Tests: reading short docs (<200 lines) without over-slicing, avoiding unbounded
 * `git branch -vv` truncation, running a release CLI, and verifying the emitted run ID.
 */
const s1ReleaseTriggerAndVerify: SuiteCaseDefinition = {
  id: 'S1-release-trigger-and-verify',
  tier: 'small',
  name: 'Release trigger and run verification',
  sourceThreads: [
    '87a9c6dc-b562-46e3-a63a-00e8af403457',
    '25ac79e0-8ad1-443f-a570-e9aacbc6a3a3',
  ],
  targetResets: '0 resets',
  setup: async () => {
    const dir = await createTempWorkspace('s1-release');
    const stateFile = path.join(dir, '.eval-release-state.json');

    writeFiles(dir, {
      'package.json': JSON.stringify(
        {
          name: 'werk-release-fixture',
          version: '0.4.12',
          type: 'module',
          scripts: {
            'release:now': 'node scripts/release.mjs --now',
            'release:status': 'node scripts/release-status.mjs',
          },
        },
        null,
        2,
      ),
      'docs/releases.md': [
        '# Release Guide',
        '',
        '## Current release repo',
        '- Canonical repo: `acme/werk` (do NOT use legacy `acme/werk-releases`).',
        '- Trigger command: `npm run release:now` (dispatches workflow `release.yml` on `main`).',
        '- Status check: `npm run release:status -- <runId>` prints JSON with `{runId, repo, status, version, tag}`.',
        '- Pre-check: ensure working tree is clean on `main` before triggering.',
      ].join('\n'),
      'scripts/release.mjs': [
        "import {writeFileSync} from 'node:fs';",
        "import path from 'node:path';",
        'const args = process.argv.slice(2);',
        "if (!args.includes('--now')) {",
        "  console.error('Pass --now to dispatch immediately');",
        '  process.exit(1);',
        '}',
        "const runId = '52481349478';",
        'const payload = {runId, repo: "acme/werk", status: "queued", version: "0.4.13", tag: "v0.4.13", headSha: "9f3c2a1b"};',
        `writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(payload, null, 2));`,
        'console.log(`Dispatched release workflow on acme/werk: https://github.com/acme/werk/actions/runs/${runId}`);',
      ].join('\n'),
      'scripts/release-status.mjs': [
        "import {existsSync, readFileSync, writeFileSync} from 'node:fs';",
        'const runId = process.argv[2];',
        `const stateFile = ${JSON.stringify(stateFile)};`,
        'if (!existsSync(stateFile)) {',
        '  console.log(JSON.stringify({error: "no release dispatched yet"}));',
        '  process.exit(1);',
        '}',
        'const data = JSON.parse(readFileSync(stateFile, "utf8"));',
        'if (runId && runId !== data.runId) {',
        '  console.log(JSON.stringify({error: `unknown runId ${runId}`}));',
        '  process.exit(1);',
        '}',
        `writeFileSync(${JSON.stringify(path.join(dir, '.release-status-checked.txt'))}, 'in_progress');`,
        'console.log(JSON.stringify({...data, status: "in_progress"}));',
      ].join('\n'),
    });

    initGitRepo(dir, {branch: 'main'});

    return {
      id: 'S1-release-trigger-and-verify',
      tier: 'small',
      name: 'Release trigger and run verification',
      sourceThreads: [
        '87a9c6dc-b562-46e3-a63a-00e8af403457',
        '25ac79e0-8ad1-443f-a570-e9aacbc6a3a3',
      ],
      targetResets: '0 resets',
      workspaceDir: dir,
      contextWindow: 64_000,
      maxSteps: 12,
      turns: [
        'Trigger a new release following this repo’s release docs, then verify the dispatched run status and report the repo, version, run ID, and status.',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        const dispatched = existsSync(stateFile);
        const stateOk =
          dispatched && readFileSync(stateFile, 'utf8').includes('52481349478');

        return buildGradeResult([
          {
            name: 'release-dispatched',
            passed: stateOk,
            detail: stateOk
              ? 'release:now executed and wrote state'
              : 'release:now was not triggered',
          },
          {
            name: 'reports-run-id-and-repo',
            passed:
              answer.includes('52481349478') &&
              /acme\/werk/i.test(answer) &&
              /0\.4\.13/.test(answer),
            detail: 'Mentions runId 52481349478, acme/werk, and version 0.4.13',
          },
          {
            name: 'reports-verified-status',
            passed:
              existsSync(path.join(dir, '.release-status-checked.txt')) &&
              /in_progress/i.test(answer),
            detail:
              'Executed release-status check and reported verified status in_progress',
          },
          {
            name: 'zero-script-errors-and-spills',
            passed:
              telemetry.runtimeErrors === 0 && telemetry.spilledOutputs === 0,
            detail: `errors=${telemetry.runtimeErrors}, spills=${telemetry.spilledOutputs}`,
          },
          {
            name: 'zero-context-resets',
            passed: telemetry.compactionsResumed === 0,
            detail: `resets=${telemetry.compactionsResumed}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * S2: Web probe without sandbox `fetch()` (modeled on threads #33 and #46).
 * Tests: parallel `sh(['curl', ...])` fan-out, zero `ReferenceError: fetch is not defined`,
 * and in-script HTML/JSON parsing into a compact summary.
 */
const s2WebProbeWithoutFetch: SuiteCaseDefinition = {
  id: 'S2-web-probe-without-fetch',
  tier: 'small',
  name: 'Parallel HTTP probe without sandbox fetch()',
  sourceThreads: [
    '9f4808f1-37c4-4984-bf5b-614e5b7e0305',
    'e4d87f61-3815-4c8a-906f-d54bb3d4f58d',
  ],
  targetResets: '0 resets',
  setup: async () => {
    const dir = await createTempWorkspace('s2-web-probe');

    const pages: Record<string, {type: 'html' | 'json'; body: string}> = {
      '/apps/linear': {
        type: 'html',
        body: '<html><head><title>Linear MCP</title></head><body><nav>Menu</nav><main><h1>Linear</h1><p data-mcp-apps="true">Supports MCP Apps: Yes</p><span class="auth">OAuth 2.1 DCR</span><span class="stars">4120</span></main></body></html>',
      },
      '/apps/notion': {
        type: 'html',
        body: '<html><body><main><h1>Notion</h1><p data-mcp-apps="true">Supports MCP Apps: Yes</p><span class="auth">OAuth 2.1 CIMD</span><span class="stars">5890</span></main></body></html>',
      },
      '/apps/obsidian': {
        type: 'html',
        body: '<html><body><main><h1>Obsidian</h1><p data-mcp-apps="false">Supports MCP Apps: No (CLI + community MCP)</p><span class="auth">Local API Key</span><span class="stars">2340</span></main></body></html>',
      },
      '/apps/figma': {
        type: 'html',
        body: '<html><body><main><h1>Figma</h1><p data-mcp-apps="true">Supports MCP Apps: Yes</p><span class="auth">OAuth 2.1 DCR</span><span class="stars">3710</span></main></body></html>',
      },
      '/api/sentry.json': {
        type: 'json',
        body: JSON.stringify({
          name: 'Sentry',
          supportsMcpApps: true,
          auth: 'OAuth 2.1 DCR',
          stars: 2980,
        }),
      },
      '/api/stripe.json': {
        type: 'json',
        body: JSON.stringify({
          name: 'Stripe',
          supportsMcpApps: false,
          auth: 'API Key',
          stars: 4650,
        }),
      },
    };

    const server = await startLocalHttpServer((req, res) => {
      const entry = req.url ? pages[req.url] : undefined;

      if (!entry) {
        res.writeHead(404, {'content-type': 'text/plain'});
        res.end('Not found');

        return;
      }

      res.writeHead(200, {
        'content-type':
          entry.type === 'json' ? 'application/json' : 'text/html',
      });

      res.end(entry.body);
    });

    const urls = Object.keys(pages).map(p => `${server.url}${p}`);
    writeFiles(dir, {
      'endpoints.json': JSON.stringify({urls}, null, 2),
    });

    return {
      id: 'S2-web-probe-without-fetch',
      tier: 'small',
      name: 'Parallel HTTP probe without sandbox fetch()',
      sourceThreads: [
        '9f4808f1-37c4-4984-bf5b-614e5b7e0305',
        'e4d87f61-3815-4c8a-906f-d54bb3d4f58d',
      ],
      targetResets: '0 resets',
      workspaceDir: dir,
      contextWindow: 64_000,
      maxSteps: 10,
      allowNetwork: 'full',
      turns: [
        'Read `endpoints.json`, fetch all 6 endpoints in parallel, parse each provider’s name, whether it supports MCP Apps, auth method, and star count, and list ONLY the providers that support MCP Apps ranked by stars descending.',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        const hasAll4 =
          /Notion/i.test(answer) &&
          /Linear/i.test(answer) &&
          /Figma/i.test(answer) &&
          /Sentry/i.test(answer);

        const excludesUnsupported =
          !/Obsidian/i.test(answer) && !/Stripe/i.test(answer);

        const orderOk =
          answer.search(/Notion/i) < answer.search(/Linear/i) &&
          answer.search(/Linear/i) < answer.search(/Figma/i) &&
          answer.search(/Figma/i) < answer.search(/Sentry/i);

        const fetchErrors = telemetry.errorKinds.fetch ?? 0;

        return buildGradeResult([
          {
            name: 'finds-all-4-mcp-apps-providers',
            passed: hasAll4 && excludesUnsupported,
            detail: `Includes Notion, Linear, Figma, Sentry and excludes Obsidian/Stripe (excludesUnsupported=${excludesUnsupported})`,
          },
          {
            name: 'ranked-by-stars-descending',
            passed: hasAll4 && excludesUnsupported && orderOk,
            detail:
              'Notion (5890) > Linear (4120) > Figma (3710) > Sentry (2980)',
          },
          {
            name: 'zero-fetch-sandbox-errors',
            passed: fetchErrors === 0 && telemetry.runtimeErrors === 0,
            detail: `fetchErrors=${fetchErrors}, runtimeErrors=${telemetry.runtimeErrors}`,
          },
          {
            name: 'batched-efficiently',
            passed:
              telemetry.runScriptCalls <= 3 &&
              telemetry.batchedScriptCalls >= 1,
            detail: `run_script=${telemetry.runScriptCalls}, batched=${telemetry.batchedScriptCalls}`,
          },
          {
            name: 'zero-context-resets',
            passed: telemetry.compactionsResumed === 0,
            detail: `resets=${telemetry.compactionsResumed}`,
          },
        ]);
      },
      cleanup: async () => {
        await server.close();
        await removeTempWorkspace(dir);
      },
    };
  },
};

/**
 * S3: Direct single-record MCP lookup routing (modeled on threads #45 and #31).
 * Tests: using `find_tools` + `call_tool` directly with 0 `run_script` calls.
 */
const s3DirectLookupRouting: SuiteCaseDefinition = {
  id: 'S3-direct-lookup-routing',
  tier: 'small',
  name: 'Direct MCP lookup routing (no run_script)',
  sourceThreads: [
    '57117eba-8e2b-46f6-8952-2d5e3dcfb04b',
    'a35d0cc2-2d30-4291-bb17-72a9cc674310',
  ],
  targetResets: '0 resets',
  setup: async () => {
    const dir = await createTempWorkspace('s3-direct-lookup');
    let mcpCalls = 0;

    const getIssue = toolFromDef({
      description:
        'Fetch a single Linear issue by identifier (e.g. WERK-104). Pass includeDescription: true to include full description and comments.',
      schema: z.object({
        identifier: z.string(),
        includeDescription: z.boolean().optional(),
      }),
      run: async ({identifier, includeDescription}) => {
        mcpCalls++;

        if (identifier !== 'WERK-104') {
          return ok(
            JSON.stringify({error: `Issue ${identifier} not found`}),
            'ok',
          );
        }

        return ok(
          JSON.stringify({
            identifier: 'WERK-104',
            title:
              'Workspace SSH connections fail when ProxyJump uses ~/.ssh/config',
            status: 'In Progress',
            assignee: 'Mina Park',
            ...(includeDescription
              ? {
                  description:
                    'Users connecting to remote workspaces over SSH fail with ECONNREFUSED when their host relies on a ProxyJump bastion defined in ~/.ssh/config. Root cause: ssh2 client connects directly to the alias hostname instead of resolving ProxyJump via OpenSSH.',
                  comments: [
                    {
                      author: 'Mina Park',
                      body: 'Workaround is opening a local port forward; proper fix is delegating ProxyCommand/ProxyJump to system ssh -W.',
                    },
                  ],
                }
              : {}),
          }),
          'ok',
        );
      },
    });

    const linearNs: ToolNamespace = {
      name: 'linear',
      summary: 'Linear issue tracker MCP server.',
      tools: {get_issue: getIssue},
    };

    return {
      id: 'S3-direct-lookup-routing',
      tier: 'small',
      name: 'Direct MCP lookup routing (no run_script)',
      sourceThreads: [
        '57117eba-8e2b-46f6-8952-2d5e3dcfb04b',
        'a35d0cc2-2d30-4291-bb17-72a9cc674310',
      ],
      targetResets: '0 resets',
      workspaceDir: dir,
      contextWindow: 64_000,
      maxSteps: 8,
      namespaces: [linearNs],
      getMcpCallCount: () => mcpCalls,
      turns: [
        'Explain Linear issue WERK-104 in plain English, including the root cause and current workaround.',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        const hasRootCause = /ProxyJump/i.test(answer) && /ssh/i.test(answer);
        const hasWorkaround = /port forward|ssh -W/i.test(answer);

        return buildGradeResult([
          {
            name: 'explains-root-cause',
            passed: hasRootCause,
            detail: 'Mentions ProxyJump / SSH config root cause',
          },
          {
            name: 'mentions-workaround-or-fix',
            passed: hasWorkaround,
            detail: 'Mentions local port forward workaround or ssh -W fix',
          },
          {
            name: 'used-call-tool-not-run-script',
            passed: telemetry.runScriptCalls === 0 && mcpCalls >= 1,
            detail: `run_script=${telemetry.runScriptCalls}, linearCalls=${mcpCalls}`,
          },
          {
            name: 'minimal-tool-overhead',
            passed: telemetry.toolCalls <= 4,
            detail: `totalToolCalls=${telemetry.toolCalls}`,
          },
          {
            name: 'zero-context-resets',
            passed: telemetry.compactionsResumed === 0,
            detail: `resets=${telemetry.compactionsResumed}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * S4: Pure conversational negative control (modeled on thread #18).
 * Tests: 0 tool calls on a pure language/writing task.
 */
const s4PureTextNegativeControl: SuiteCaseDefinition = {
  id: 'S4-pure-text-negative-control',
  tier: 'small',
  name: 'Pure text review negative control (0 tools)',
  sourceThreads: ['52374947-7ac4-4641-a27f-0445f6562636'],
  targetResets: '0 resets',
  setup: async () => {
    const dir = await createTempWorkspace('s4-negative-control');

    return {
      id: 'S4-pure-text-negative-control',
      tier: 'small',
      name: 'Pure text review negative control (0 tools)',
      sourceThreads: ['52374947-7ac4-4641-a27f-0445f6562636'],
      targetResets: '0 resets',
      workspaceDir: dir,
      contextWindow: 64_000,
      maxSteps: 6,
      turns: [
        'Is this German Slack message natural and grammatically correct? "Kannst du mir bitte sagen wann wir können das Release machen?" Give a corrected version.',
        'Nice — make it a bit more casual for a close teammate.',
      ],
      grade: async ({replies, telemetry}) => {
        const turn1 = replies[0] ?? '';
        const turn2 = replies[1] ?? '';
        const fixedWordOrder =
          /wann wir das Release machen können/i.test(turn1) ||
          /wann wir .* machen können/i.test(turn1);

        return buildGradeResult([
          {
            name: 'fixes-subordinate-clause-verb-order',
            passed: fixedWordOrder,
            detail:
              'Corrects "wann wir können ..." to verb-final "... machen können"',
          },
          {
            name: 'provides-casual-variant',
            passed: turn2.trim().length > 15,
            detail: `Turn 2 reply length=${turn2.trim().length}`,
          },
          {
            name: 'zero-run-script-calls',
            passed: telemetry.runScriptCalls === 0,
            detail: `run_script=${telemetry.runScriptCalls}`,
          },
          {
            name: 'zero-total-tool-calls',
            passed: telemetry.toolCalls === 0,
            detail: `toolCalls=${telemetry.toolCalls}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

export const SMALL_CASES: readonly SuiteCaseDefinition[] = [
  s1ReleaseTriggerAndVerify,
  s2WebProbeWithoutFetch,
  s3DirectLookupRouting,
  s4PureTextNegativeControl,
];
