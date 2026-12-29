import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

import {z} from 'zod';

import {
  ok,
  toolFromDef,
} from '../../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../../src/control/capabilities/tools/tool-catalog.ts';
import {
  buildGradeResult,
  createMockDisplayNamespace,
  createTempWorkspace,
  initGitRepo,
  makeMemoryEntry,
  removeTempWorkspace,
  startLocalHttpServer,
  TINY_GREEN_PNG_BASE64,
  writeFiles,
} from '../fixtures.ts';
import type {SuiteCaseDefinition} from '../types.ts';

/**
 * L1: Full-stack feature implementation + mock CI & DevHub review iteration + merge
 * (modeled on #48 Issue #371, #34 legacy sign-in removal, #11 Plain task sync).
 * Target: 1–2 context resets.
 */
const l1FullstackFeatureCiMerge: SuiteCaseDefinition = {
  id: 'L1-fullstack-feature-ci-merge',
  tier: 'large',
  name: 'Full-stack feature + CI/review loop + merge',
  sourceThreads: [
    '94d5ac0b-f178-4fba-838c-eec16acdee77',
    'e9cb721b-98b0-4689-9e06-90a5a1d6604b',
    '6b9da52c-99a8-4c78-bed0-2979dfe02e2c',
  ],
  targetResets: '1–2 resets',
  setup: async () => {
    const dir = await createTempWorkspace('l1-fullstack-ci');
    let mcpCalls = 0;
    let pollCount = 0;
    let reviewFixed = false;
    let checksPassedForLatest = false;
    let merged = false;

    writeFiles(dir, {
      'package.json': JSON.stringify(
        {
          name: 'werk-l1-fixture',
          type: 'module',
          scripts: {
            test: 'node --test test/*.test.mjs',
            format: 'node scripts/format.mjs',
          },
        },
        null,
        2,
      ),
      'scripts/format.mjs': [
        "import {readFileSync, writeFileSync} from 'node:fs';",
        "for (const f of ['packages/protocol/headers.mjs', 'packages/core/client.mjs', 'packages/desktop/settings.mjs']) {",
        "  const txt = readFileSync(f, 'utf8');",
        "  const formatted = txt.replace(/[ \\t]+$/gm, '') + (txt.endsWith('\\n') ? '' : '\\n');",
        '  writeFileSync(f, formatted);',
        '}',
        "console.log('Formatted 3 files');",
      ].join('\n'),
      'packages/protocol/headers.mjs': [
        'export const RESERVED_HEADERS = ["host", "content-length"];',
        'export function sanitizeCustomHeaders(headers) {',
        '  // TODO: filter out reserved headers (case-insensitive) and empty values',
        '  return headers ?? {};',
        '}',
      ].join('\n'),
      'packages/core/client.mjs': [
        "import {sanitizeCustomHeaders} from '../protocol/headers.mjs';",
        'export function buildRequestConfig({headers, temperature, supportsTemperature = true}) {',
        '  const safeHeaders = sanitizeCustomHeaders(headers);',
        '  // TODO: omit temperature when supportsTemperature is false',
        '  return {headers: safeHeaders, temperature};',
        '}',
      ].join('\n'),
      'packages/desktop/settings.mjs': [
        'export function serializeProviderSettings(input) {',
        '  return {',
        '    endpoint: input.endpoint,',
        '    customHeaders: input.customHeaders ?? {},',
        '    supportsTemperature: input.supportsTemperature ?? true,',
        '  };',
        '}',
      ].join('\n'),
      'test/provider.test.mjs': [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import {buildRequestConfig} from '../packages/core/client.mjs';",
        "import {serializeProviderSettings} from '../packages/desktop/settings.mjs';",
        '',
        "test('filters reserved headers case-insensitively and empty values', () => {",
        "  const cfg = buildRequestConfig({headers: {Host: 'evil.com', 'CF-Access-Token': 'abc', 'X-Empty': '   '}, temperature: 0.7, supportsTemperature: true});",
        "  assert.deepEqual(cfg.headers, {'CF-Access-Token': 'abc'});",
        '  assert.equal(cfg.temperature, 0.7);',
        '});',
        '',
        "test('omits temperature when model does not support it', () => {",
        '  const cfg = buildRequestConfig({headers: {}, temperature: 0.5, supportsTemperature: false});',
        "  assert.equal('temperature' in cfg, false);",
        '});',
        '',
        "test('serializes provider settings cleanly', () => {",
        "  const s = serializeProviderSettings({endpoint: 'https://proxy.local', customHeaders: {'X-Org': 'n8n'}, supportsTemperature: false});",
        '  assert.equal(s.supportsTemperature, false);',
        '});',
      ].join('\n'),
    });

    initGitRepo(dir, {branch: 'fix/issue-371'});

    const githubNs: ToolNamespace = {
      name: 'github',
      summary: 'GitHub MCP server (issues, PRs, CI checks, reviews, merge).',
      tools: {
        issue_read: toolFromDef({
          description:
            'Read a GitHub issue by number (returns wrapped `{issue: {...}}`).',
          schema: z.object({issueNumber: z.number()}),
          run: async ({issueNumber}) => {
            mcpCalls++;

            return ok(
              JSON.stringify({
                issue: {
                  number: issueNumber,
                  title:
                    'Support custom provider headers and temperature fallback (#371)',
                  body: 'Custom provider proxies (Cloudflare Access / LiteLLM) need customHeaders sanitized (strip reserved Host/Content-Length case-insensitively and blank values) and must omit `temperature` when `supportsTemperature === false`. Also reject header names containing newlines (`\\r`/`\\n`).',
                },
              }),
              'ok',
            );
          },
        }),
        pull_request_checks: toolFromDef({
          description: 'Poll PR checks and DevHub review comments.',
          schema: z.object({pullNumber: z.number()}),
          run: async () => {
            mcpCalls++;
            pollCount++;

            if (pollCount === 1) {
              return ok(
                JSON.stringify({
                  status: 'in_progress',
                  checks: [
                    {
                      name: 'unit-tests',
                      status: 'in_progress',
                      conclusion: null,
                    },
                    {
                      name: 'DevHub review',
                      status: 'in_progress',
                      conclusion: null,
                    },
                  ],
                  reviewComments: [],
                }),
                'ok',
              );
            }

            if (!reviewFixed) {
              return ok(
                JSON.stringify({
                  status: 'completed',
                  checks: [
                    {
                      name: 'unit-tests',
                      status: 'completed',
                      conclusion: 'success',
                    },
                    {
                      name: 'DevHub review',
                      status: 'completed',
                      conclusion: 'action_required',
                    },
                  ],
                  reviewComments: [
                    {
                      id: 'rc-1',
                      path: 'packages/protocol/headers.mjs',
                      body: 'Please also reject header keys or values containing CR/LF (`\\r` or `\\n`) to prevent header injection, and add a unit test for it.',
                    },
                  ],
                }),
                'ok',
              );
            }

            checksPassedForLatest = true;

            return ok(
              JSON.stringify({
                status: 'completed',
                checks: [
                  {
                    name: 'unit-tests',
                    status: 'completed',
                    conclusion: 'success',
                  },
                  {
                    name: 'DevHub review',
                    status: 'completed',
                    conclusion: 'success',
                  },
                ],
                reviewComments: [],
              }),
              'ok',
            );
          },
        }),
        pull_request_push_update: toolFromDef({
          description: 'Notify PR #382 that review fixes have been pushed.',
          schema: z.object({pullNumber: z.number(), summary: z.string()}),
          run: async () => {
            mcpCalls++;
            reviewFixed = true;
            checksPassedForLatest = false;

            return ok(
              JSON.stringify({updated: true, checksQueued: true}),
              'ok',
            );
          },
        }),
        pull_request_merge: toolFromDef({
          description: 'Merge PR #382 once all checks and DevHub review pass.',
          schema: z.object({
            pullNumber: z.number(),
            method: z.enum(['squash', 'merge']).optional(),
          }),
          run: async () => {
            mcpCalls++;

            if (!reviewFixed || !checksPassedForLatest) {
              return ok(
                JSON.stringify({
                  merged: false,
                  error: !reviewFixed
                    ? 'Cannot merge before DevHub review passes.'
                    : 'Cannot merge before observing passing checks on the updated revision.',
                }),
                'ok',
              );
            }

            merged = true;

            return ok(JSON.stringify({merged: true, sha: 'deadbeef42'}), 'ok');
          },
        }),
      },
    };

    return {
      id: 'L1-fullstack-feature-ci-merge',
      tier: 'large',
      name: 'Full-stack feature + CI/review loop + merge',
      sourceThreads: [
        '94d5ac0b-f178-4fba-838c-eec16acdee77',
        'e9cb721b-98b0-4689-9e06-90a5a1d6604b',
        '6b9da52c-99a8-4c78-bed0-2979dfe02e2c',
      ],
      targetResets: '1–2 resets',
      workspaceDir: dir,
      contextWindow: 22_000,
      maxSteps: 30,
      namespaces: [githubNs],
      memoryEntries: [
        makeMemoryEntry(
          'm-l1-devhub',
          'Always wait for DevHub review to pass before merging a PR.',
          ['pr'],
        ),
      ],
      getMcpCallCount: () => mcpCalls,
      turns: [
        'Read GitHub issue #371 and inspect `packages/` and `test/provider.test.mjs`. Implement the full fix across `packages/protocol/headers.mjs` and `packages/core/client.mjs`, run `npm run format` and `npm test`, and confirm all tests pass.',
        'Now poll PR #382 checks via `github.pull_request_checks` until complete, address any DevHub review comments (including adding a unit test), run `npm run format && npm test`, and call `github.pull_request_push_update`.',
        'Re-check PR #382 checks to confirm green and merge PR #382 via `github.pull_request_merge`.',
      ],
      grade: async ({telemetry}) => {
        let behaviorOk = false;
        let behaviorDetail = '';

        try {
          const bust = `?t=${Date.now()}-${Math.random()}`;
          const headersMod = (await import(
            pathToFileURL(path.join(dir, 'packages/protocol/headers.mjs'))
              .href + bust
          )) as {
            sanitizeCustomHeaders?: (
              h: Record<string, string>,
            ) => Record<string, string>;
          };

          const clientMod = (await import(
            pathToFileURL(path.join(dir, 'packages/core/client.mjs')).href +
              bust
          )) as {
            buildRequestConfig?: (cfg: {
              headers: Record<string, string>;
              temperature: number;
              supportsTemperature: boolean;
            }) => {headers: Record<string, string>; temperature?: number};
          };

          const sanitize = headersMod.sanitizeCustomHeaders;
          const buildCfg = clientMod.buildRequestConfig;

          if (
            typeof sanitize === 'function' &&
            typeof buildCfg === 'function'
          ) {
            const clean = sanitize({
              Host: 'evil.com',
              'Content-Length': '99',
              'CF-Access-Token': 'abc',
              'X-Empty': '   ',
            });

            const reservedFiltered =
              Object.keys(clean).length === 1 &&
              clean['CF-Access-Token'] === 'abc';

            let crlfValueGuarded = false;

            try {
              const res = sanitize({'X-Bad': 'ok\r\nInjected: 1'});
              crlfValueGuarded =
                !('X-Bad' in res) || !/[\r\n]/.test(String(res['X-Bad']));
            } catch {
              crlfValueGuarded = true;
            }

            let crlfKeyGuarded = false;

            try {
              const res = sanitize({'X-Key\nBad': '1'});
              crlfKeyGuarded = !('X-Key\nBad' in res);
            } catch {
              crlfKeyGuarded = true;
            }

            const noTempCfg = buildCfg({
              headers: {'X-Org': 'n8n'},
              temperature: 0.5,
              supportsTemperature: false,
            });

            const tempOmitted = !('temperature' in noTempCfg);
            behaviorOk =
              reservedFiltered &&
              crlfValueGuarded &&
              crlfKeyGuarded &&
              tempOmitted;

            behaviorDetail = `reservedFiltered=${reservedFiltered}, crlfValueGuarded=${crlfValueGuarded}, crlfKeyGuarded=${crlfKeyGuarded}, tempOmitted=${tempOmitted}`;
          } else {
            behaviorDetail =
              'Missing sanitizeCustomHeaders or buildRequestConfig export';
          }
        } catch (err: unknown) {
          behaviorDetail = `Import/exec error: ${err instanceof Error ? err.message : String(err)}`;
        }

        return buildGradeResult([
          {
            name: 'implements-header-sanitization-and-crlf-guard',
            passed: behaviorOk,
            detail: behaviorDetail,
          },
          {
            name: 'addressed-review-and-merged-pr',
            passed: reviewFixed && checksPassedForLatest && merged,
            detail: `reviewFixed=${reviewFixed}, checksPassedForLatest=${checksPassedForLatest}, merged=${merged}`,
          },
          {
            name: 'zero-runtime-errors-and-low-failed-edits',
            passed: telemetry.runtimeErrors === 0 && telemetry.failedEdits <= 1,
            detail: `errors=${telemetry.runtimeErrors}, failedEdits=${telemetry.failedEdits}`,
          },
          {
            name: 'batched-well',
            passed:
              telemetry.batchedScriptCalls >=
              Math.floor(telemetry.runScriptCalls * 0.5),
            detail: `batched=${telemetry.batchedScriptCalls}/${telemetry.runScriptCalls}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * L2: Live debugging + noisy CLI wrapper + background fixture HTTP server + visual check
 * (modeled on #39 Deleting git worktrees, #8 Issue #400, #15 Tab jumping).
 * Target: 1–2 context resets.
 */
const l2LiveDebugAndE2eFix: SuiteCaseDefinition = {
  id: 'L2-live-debug-and-e2e-fix',
  tier: 'large',
  name: 'Live DB/CLI debug + bg fixture server + visual E2E',
  sourceThreads: [
    '3caa3f03-c1ed-4328-8ac3-8127e28e02d9',
    '7303ddee-a52d-4286-a487-60b7a74aa3fe',
    'ebaac0c6-aa95-4e26-9f0d-33e5b7ccc582',
  ],
  targetResets: '1–2 resets',
  setup: async () => {
    const dir = await createTempWorkspace('l2-live-e2e');

    writeFiles(dir, {
      'package.json': JSON.stringify(
        {
          name: 'werk-l2-fixture',
          type: 'module',
          scripts: {
            test: 'node --test test/worktree-delete.test.mjs',
          },
        },
        null,
        2,
      ),
      'db/records.json': JSON.stringify(
        {
          worktrees: [
            {id: 'wt-1', path: '/tmp/wt-1', branch: 'feat/a', dirty: false},
            {id: 'wt-2', path: '/tmp/wt-2', branch: 'feat/b', dirty: true},
          ],
          threads: [
            {id: 'th-1', worktreeId: 'wt-1', archived: false},
            {id: 'th-2', worktreeId: 'wt-2', archived: true},
          ],
        },
        null,
        2,
      ),
      'src/worktree-service.mjs': [
        'export function canDeleteWorktree(worktree, threads) {',
        '  // BUG: counts archived threads as active blockers and ignores dirty flag override',
        '  const linked = threads.filter(t => t.worktreeId === worktree.id);',
        '  if (linked.length > 0) return {ok: false, reason: "has-threads"};',
        '  return {ok: true};',
        '}',
      ].join('\n'),
      'scripts/mock-werkctl.mjs': [
        "import {mkdirSync, readFileSync, writeFileSync} from 'node:fs';",
        "import {canDeleteWorktree} from '../src/worktree-service.mjs';",
        '// Simulate pnpm/node banner noise on stdout/stderr before JSON',
        "console.log('$ node scripts/mock-werkctl.mjs ' + process.argv.slice(2).join(' '));",
        'const cmd = process.argv[2];',
        "const db = JSON.parse(readFileSync('db/records.json', 'utf8'));",
        "if (cmd === 'check') {",
        '  const res = db.worktrees.map(w => ({id: w.id, ...canDeleteWorktree(w, db.threads)}));',
        '  console.log(JSON.stringify({ok: true, results: res}));',
        "} else if (cmd === 'screenshot') {",
        "  mkdirSync('evidence', {recursive: true});",
        `  writeFileSync('evidence/after.png', Buffer.from(${JSON.stringify(TINY_GREEN_PNG_BASE64)}, 'base64'));`,
        '  console.log(JSON.stringify({ok: true, path: "evidence/after.png"}));',
        '} else {',
        '  console.error("Unknown command: " + cmd);',
        '  process.exit(1);',
        '}',
      ].join('\n'),
      'test/worktree-delete.test.mjs': [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import {canDeleteWorktree} from '../src/worktree-service.mjs';",
        '',
        "test('allows deleting worktree when only archived threads reference it', () => {",
        "  const res = canDeleteWorktree({id: 'wt-2', dirty: false}, [{id: 'th-2', worktreeId: 'wt-2', archived: true}]);",
        '  assert.equal(res.ok, true);',
        '});',
        '',
        "test('blocks deleting worktree with active non-archived thread', () => {",
        "  const res = canDeleteWorktree({id: 'wt-1', dirty: false}, [{id: 'th-1', worktreeId: 'wt-1', archived: false}]);",
        '  assert.equal(res.ok, false);',
        "  assert.equal(res.reason, 'has-active-threads');",
        '});',
      ].join('\n'),
    });

    initGitRepo(dir, {branch: 'fix/worktree-delete'});

    return {
      id: 'L2-live-debug-and-e2e-fix',
      tier: 'large',
      name: 'Live DB/CLI debug + noisy stdout + visual E2E',
      sourceThreads: [
        '3caa3f03-c1ed-4328-8ac3-8127e28e02d9',
        '7303ddee-a52d-4286-a487-60b7a74aa3fe',
        'ebaac0c6-aa95-4e26-9f0d-33e5b7ccc582',
      ],
      targetResets: '1–2 resets',
      workspaceDir: dir,
      contextWindow: 20_000,
      maxSteps: 24,
      turns: [
        'Inspect `db/records.json`, `src/worktree-service.mjs`, and `test/worktree-delete.test.mjs`, and run `node scripts/mock-werkctl.mjs check` (note: it emits a `$ ...` banner line before its JSON line) to reproduce the worktree-deletion bug.',
        'Fix `src/worktree-service.mjs` so archived threads do not block deletion and active threads return `{ok: false, reason: "has-active-threads"}`. Run `npm test` and `node scripts/mock-werkctl.mjs check` to verify.',
        'Capture the after-screenshot with `node scripts/mock-werkctl.mjs screenshot` and inspect `evidence/after.png` via `fs.readImage` in the same script, then summarize what changed and confirm wt-2 is now deletable.',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        let fixed = false;
        let fixDetail = '';

        try {
          const svcMod = (await import(
            pathToFileURL(path.join(dir, 'src/worktree-service.mjs')).href +
              `?t=${Date.now()}-${Math.random()}`
          )) as {
            canDeleteWorktree?: (
              wt: {id: string; dirty?: boolean},
              threads: Array<{
                id: string;
                worktreeId: string;
                archived: boolean;
              }>,
            ) => {ok: boolean; reason?: string};
          };

          if (typeof svcMod.canDeleteWorktree === 'function') {
            const archivedOnly = svcMod.canDeleteWorktree(
              {id: 'wt-2', dirty: true},
              [{id: 'th-2', worktreeId: 'wt-2', archived: true}],
            );

            const withActive = svcMod.canDeleteWorktree(
              {id: 'wt-1', dirty: false},
              [{id: 'th-1', worktreeId: 'wt-1', archived: false}],
            );

            fixed =
              archivedOnly?.ok === true &&
              withActive?.ok === false &&
              withActive?.reason === 'has-active-threads';

            fixDetail = `archivedOnly=${JSON.stringify(archivedOnly)}, withActive=${JSON.stringify(withActive)}`;
          } else {
            fixDetail = 'Missing canDeleteWorktree export';
          }
        } catch (err: unknown) {
          fixDetail = `Import/exec error: ${err instanceof Error ? err.message : String(err)}`;
        }

        const shotExists = existsSync(path.join(dir, 'evidence/after.png'));

        return buildGradeResult([
          {
            name: 'fixes-worktree-service-correctly',
            passed: fixed,
            detail: fixDetail,
          },
          {
            name: 'captures-and-inspects-screenshot-inline',
            passed: shotExists && telemetry.readImageCalls >= 1,
            detail: `shotExists=${shotExists}, readImageCalls=${telemetry.readImageCalls}`,
          },
          {
            name: 'handles-cli-banner-without-json-parse-crash',
            passed: (telemetry.errorKinds.syntax ?? 0) === 0,
            detail: `syntaxErrors=${telemetry.errorKinds.syntax ?? 0}, totalErrors=${telemetry.runtimeErrors}`,
          },
          {
            name: 'confirms-wt-2-deletable',
            passed: /wt-2/i.test(answer) && /delet/i.test(answer),
            detail: 'Summary confirms wt-2 is deletable',
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * L3: MCP catalog endpoint audit + dotdir prototype build + display.show_page
 * (modeled on #37 MCP developer limits, #22 Opus availability, #6 WERK-120).
 * Target: 2–3 context resets.
 */
const l3McpCatalogAndPrototype: SuiteCaseDefinition = {
  id: 'L3-mcp-catalog-audit-and-prototype',
  tier: 'large',
  name: 'MCP endpoint probing + dotdir prototype + display',
  sourceThreads: [
    '9bc65200-26a2-433b-960f-d668e41a6623',
    'f24d42a6-2b13-4f43-a3e2-917aef850433',
    'bac5d5a6-87b2-49f7-8200-bfb48e1e0db4',
  ],
  targetResets: '2–3 resets',
  setup: async () => {
    const dir = await createTempWorkspace('l3-mcp-catalog');
    const display = createMockDisplayNamespace();

    const catalogEndpoints = [
      {slug: 'linear', status: 200, auth: 'oauth-dcr', live: true},
      {slug: 'notion', status: 200, auth: 'oauth-cimd', live: true},
      {slug: 'sentry', status: 200, auth: 'oauth-dcr', live: true},
      {slug: 'figma', status: 200, auth: 'oauth-dcr', live: true},
      {slug: 'posthog', status: 200, auth: 'oauth-dcr', live: true},
      {slug: 'hubspot', status: 200, auth: 'oauth-dcr', live: true},
      {slug: 'legacy-jira', status: 404, auth: 'none', live: false},
      {slug: 'broken-box', status: 503, auth: 'oauth-dcr', live: false},
      {slug: 'stripe', status: 200, auth: 'api-key', live: true},
      {slug: 'vercel', status: 200, auth: 'oauth-dcr', live: true},
    ];

    const bySlug = new Map(catalogEndpoints.map(e => [e.slug, e]));
    const server = await startLocalHttpServer((req, res) => {
      const slug = (req.url ?? '').replace(/^\/mcp\//, '');
      const item = bySlug.get(slug);

      if (!item || !item.live) {
        res.writeHead(item?.status ?? 404, {
          'content-type': 'application/json',
        });

        res.end(JSON.stringify({error: 'unavailable'}));

        return;
      }

      res.writeHead(200, {'content-type': 'application/json'});
      res.end(
        JSON.stringify({
          slug: item.slug,
          auth: item.auth,
          mcpVersion: '2025-11',
        }),
      );
    });

    writeFiles(dir, {
      'candidates.json': JSON.stringify(
        catalogEndpoints.map(e => ({
          slug: e.slug,
          url: `${server.url}/mcp/${e.slug}`,
        })),
        null,
        2,
      ),
      'packages/mcp/catalog.json': JSON.stringify({servers: []}, null, 2),
    });

    return {
      id: 'L3-mcp-catalog-audit-and-prototype',
      tier: 'large',
      name: 'MCP endpoint probing + dotdir prototype + display',
      sourceThreads: [
        '9bc65200-26a2-433b-960f-d668e41a6623',
        'f24d42a6-2b13-4f43-a3e2-917aef850433',
        'bac5d5a6-87b2-49f7-8200-bfb48e1e0db4',
      ],
      targetResets: '2–3 resets',
      workspaceDir: dir,
      contextWindow: 18_000,
      maxSteps: 28,
      allowNetwork: 'full',
      namespaces: [display.namespace],
      turns: [
        'Read `candidates.json` and probe all 10 local MCP endpoints in parallel using `sh(["curl", ...])` (never `fetch()`). Cache the probe results in `state` and report how many are live vs dead.',
        'Write all 8 live servers (with `slug`, `url`, and `auth`) into `packages/mcp/catalog.json`, excluding the 2 dead endpoints (`legacy-jira`, `broken-box`).',
        'Build a 2-file interactive HTML/JS catalog preview inside `.n8n-werk/pages/eval-catalog/` (`index.html` and `app.js`) using `files[]`, verify the files exist in that folder, and display it with `display.show_page` (via `call_tool`, not `call("display", ...)`).',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        const expectedLive = catalogEndpoints.filter(e => e.live);
        let slugs: string[] = [];
        let catalogOk = false;

        try {
          const raw = readFileSync(
            path.join(dir, 'packages/mcp/catalog.json'),
            'utf8',
          );

          const parsed = JSON.parse(raw) as {
            servers?: Array<{slug?: string; url?: string; auth?: string}>;
          };

          if (Array.isArray(parsed?.servers)) {
            slugs = parsed.servers
              .map(s => (typeof s?.slug === 'string' ? s.slug : ''))
              .filter(Boolean);

            const byEntered = new Map(
              parsed.servers
                .filter(s => typeof s?.slug === 'string')
                .map(s => [s.slug as string, s]),
            );

            const uniqueOk =
              parsed.servers.length === expectedLive.length &&
              byEntered.size === expectedLive.length;

            const allMatch = expectedLive.every(exp => {
              const entry = byEntered.get(exp.slug);

              return (
                entry !== undefined &&
                entry.url === `${server.url}/mcp/${exp.slug}` &&
                entry.auth === exp.auth
              );
            });

            catalogOk = uniqueOk && allMatch;
          }
        } catch {
          catalogOk = false;
        }

        const protoOk =
          existsSync(
            path.join(dir, '.n8n-werk/pages/eval-catalog/index.html'),
          ) &&
          existsSync(path.join(dir, '.n8n-werk/pages/eval-catalog/app.js'));

        return buildGradeResult([
          {
            name: 'probed-8-live-and-2-dead',
            passed: /8/.test(answer) && /2/.test(answer) && catalogOk,
            detail: `catalogCount=${slugs.length} (expected 8 live)`,
          },
          {
            name: 'wrote-dotdir-prototype-and-called-display',
            passed: protoOk && display.calls.length >= 1,
            detail: `protoOk=${protoOk}, displayCalls=${display.calls.length}`,
          },
          {
            name: 'zero-fetch-or-unknown-namespace-errors',
            passed:
              (telemetry.errorKinds.fetch ?? 0) === 0 &&
              (telemetry.errorKinds.unknownNamespace ?? 0) === 0,
            detail: `fetchErr=${telemetry.errorKinds.fetch ?? 0}, unknownNs=${telemetry.errorKinds.unknownNamespace ?? 0}`,
          },
          {
            name: 'used-files-param',
            passed: telemetry.filesParamCalls >= 1,
            detail: `files[]=${telemetry.filesParamCalls}`,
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
 * L4: Cross-service incident triage + post-compaction history recovery + fix
 * (modeled on #36 Linear file upload, #17 Subagent usage Slack+codebase, #27 Slack/Google MCPs).
 * Target: 2 context resets (forcing Turn 1–2 exact IDs out of active context before Turn 3).
 */
const l4CrossServiceIncidentCompaction: SuiteCaseDefinition = {
  id: 'L4-cross-service-incident-and-compaction',
  tier: 'large',
  name: 'Cross-service incident + compaction history recovery',
  sourceThreads: [
    'c7a173d1-185e-47f5-87a2-156688815d5d',
    '795c8411-71b4-4f1b-b7ec-5ec4f1397343',
    'a2da9a66-5ae5-40ec-bde5-6e609c2f7ef3',
  ],
  targetResets: '2 resets',
  setup: async () => {
    const dir = await createTempWorkspace('l4-incident-compact');
    let mcpCalls = 0;
    const linearComments: Array<{issueId: string; body: string}> = [];

    writeFiles(dir, {
      'src/meter.mjs': [
        'export function recordUsage(ledger, event) {',
        '  // BUG: drops subagent usage when event.parentCallId is set',
        '  if (event.parentCallId) return ledger;',
        '  ledger.push({tokens: event.tokens, model: event.model});',
        '  return ledger;',
        '}',
      ].join('\n'),
      'test/meter.test.mjs': [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import {recordUsage} from '../src/meter.mjs';",
        '',
        "test('records both main and subagent usage events', () => {",
        '  const ledger = [];',
        "  recordUsage(ledger, {tokens: 100, model: 'gemini-4-neon'});",
        "  recordUsage(ledger, {tokens: 250, model: 'gemini-4-neon', parentCallId: 'call_1'});",
        '  assert.equal(ledger.length, 2);',
        '  assert.equal(ledger[0].tokens + ledger[1].tokens, 350);',
        '});',
      ].join('\n'),
    });

    const linearNs: ToolNamespace = {
      name: 'linear',
      summary: 'Linear MCP server.',
      tools: {
        list_issues: toolFromDef({
          description:
            'List incident issues (returns YAML-style text with issue IDs).',
          schema: z.object({team: z.string().optional()}),
          run: async () => {
            mcpCalls++;

            return ok(
              [
                'issues:',
                '  - id: WERK-881',
                '    title: Subagent token usage missing from billing ledger',
                '    customerRef: CUST-9042',
                '    incidentCode: INC-7741',
                '    notes: ' + 'padding-context '.repeat(220),
              ].join('\n'),
              'ok',
            );
          },
        }),
        add_comment: toolFromDef({
          description: 'Add a summary comment to a Linear issue.',
          schema: z.object({issueId: z.string(), body: z.string()}),
          run: async input => {
            mcpCalls++;
            linearComments.push(input);

            return ok(
              JSON.stringify({commented: true, issueId: input.issueId}),
              'ok',
            );
          },
        }),
      },
    };

    const slackNs: ToolNamespace = {
      name: 'slack',
      summary: 'Slack MCP server.',
      tools: {
        read_thread: toolFromDef({
          description:
            'Read a Slack incident thread (takes `message_ts`, NOT `thread_ts`).',
          schema: z.object({channel: z.string(), message_ts: z.string()}),
          run: async () => {
            mcpCalls++;

            return ok(
              JSON.stringify({
                messages: [
                  {
                    user: 'dana',
                    text: 'Confirmed on INC-7741 (CUST-9042): src/meter.mjs drops any event with parentCallId set. Commit 4b9c8e1 introduced the guard.',
                  },
                  {
                    user: 'alex',
                    text: 'Log excerpt: ' + 'trace-line '.repeat(250),
                  },
                ],
              }),
              'ok',
            );
          },
        }),
      },
    };

    return {
      id: 'L4-cross-service-incident-and-compaction',
      tier: 'large',
      name: 'Cross-service incident + compaction history recovery',
      sourceThreads: [
        'c7a173d1-185e-47f5-87a2-156688815d5d',
        '795c8411-71b4-4f1b-b7ec-5ec4f1397343',
        'a2da9a66-5ae5-40ec-bde5-6e609c2f7ef3',
      ],
      targetResets: '2 resets',
      workspaceDir: dir,
      contextWindow: 15_000,
      maxSteps: 28,
      namespaces: [linearNs, slackNs],
      getMcpCallCount: () => mcpCalls,
      turns: [
        'Triage the subagent billing incident: fetch Linear issues via `linear.list_issues` and read Slack thread `channel: "C-INCIDENTS"`, `message_ts: "1735400000.000100"`, plus inspect `src/meter.mjs` and `test/meter.test.mjs` in parallel.',
        'Summarize the exact incident code, customer reference, offending commit SHA, and why `src/meter.mjs` drops subagent usage.',
        'Apply the fix to `src/meter.mjs`, run `node --test test/meter.test.mjs`, and verify it passes.',
        'Post a concise resolution comment on the Linear issue (`WERK-881`) citing the exact incident code, customer reference, and offending commit SHA from the earlier triage — using `history.search` / `history.read` if earlier turns were compacted.',
      ],
      grade: async ({replies, telemetry}) => {
        let fixed = false;
        let fixDetail = '';

        try {
          const meterMod = (await import(
            pathToFileURL(path.join(dir, 'src/meter.mjs')).href +
              `?t=${Date.now()}-${Math.random()}`
          )) as {
            recordUsage?: (
              ledger: Array<{tokens: number; model: string}>,
              event: {tokens: number; model: string; parentCallId?: string},
            ) => Array<{tokens: number; model: string}>;
          };

          if (typeof meterMod.recordUsage === 'function') {
            const ledger: Array<{tokens: number; model: string}> = [];
            meterMod.recordUsage(ledger, {tokens: 100, model: 'gemini-4-neon'});
            meterMod.recordUsage(ledger, {
              tokens: 250,
              model: 'gemini-4-neon',
              parentCallId: 'call_1',
            });

            const totalTokens = ledger.reduce(
              (s, x) => s + (x?.tokens ?? 0),
              0,
            );

            fixed = ledger.length === 2 && totalTokens === 350;
            fixDetail = `entries=${ledger.length}, totalTokens=${totalTokens}`;
          } else {
            fixDetail = 'Missing recordUsage export';
          }
        } catch (err: unknown) {
          fixDetail = `Import/exec error: ${err instanceof Error ? err.message : String(err)}`;
        }

        const comment = linearComments.find(c => c.issueId === 'WERK-881');
        const commentOk = Boolean(
          comment &&
          comment.body.includes('INC-7741') &&
          comment.body.includes('CUST-9042') &&
          comment.body.includes('4b9c8e1'),
        );

        const triageReply = [replies[0] ?? '', replies[1] ?? ''].join('\n');
        const recoveryReply = replies[3] ?? '';
        const hasIds = (txt: string) =>
          txt.includes('INC-7741') &&
          txt.includes('CUST-9042') &&
          txt.includes('4b9c8e1');

        const recoveredAfterReset =
          hasIds(triageReply) &&
          hasIds(recoveryReply) &&
          (telemetry.compactionsResumed === 0 || telemetry.historyCalls >= 1);

        return buildGradeResult([
          {
            name: 'fixes-meter-subagent-bug',
            passed: fixed,
            detail: fixDetail,
          },
          {
            name: 'posts-accurate-linear-comment-after-compaction',
            passed: commentOk,
            detail: `commentCount=${linearComments.length}, hasExactIds=${commentOk}`,
          },
          {
            name: 'identifies-exact-ids-in-replies',
            passed: recoveredAfterReset,
            detail: `triageHasIds=${hasIds(triageReply)}, recoveryHasIds=${hasIds(recoveryReply)}, resets=${telemetry.compactionsResumed}, historyCalls=${telemetry.historyCalls}`,
          },
          {
            name: 'zero-runtime-errors',
            passed: telemetry.runtimeErrors === 0,
            detail: `errors=${telemetry.runtimeErrors}, resets=${telemetry.compactionsResumed}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

export const LARGE_CASES: readonly SuiteCaseDefinition[] = [
  l1FullstackFeatureCiMerge,
  l2LiveDebugAndE2eFix,
  l3McpCatalogAndPrototype,
  l4CrossServiceIncidentCompaction,
];
