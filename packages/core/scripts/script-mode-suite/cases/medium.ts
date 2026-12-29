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
  TINY_DARK_PNG_BASE64,
  TINY_PNG_BASE64,
  writeFiles,
  writeTinyPng,
} from '../fixtures.ts';
import type {SuiteCaseDefinition} from '../types.ts';

function generatePaddedTsFile(
  header: string,
  inserts: Array<{atLine: number; block: string}>,
  totalLines: number,
): string {
  const byLine = new Map(inserts.map(i => [i.atLine, i.block]));
  const lines: string[] = [header];
  let i = 1;

  while (lines.length < totalLines) {
    const custom = byLine.get(lines.length + 1);

    if (custom) {
      lines.push(...custom.split('\n'));
    } else {
      lines.push(
        `export function helperPad${i}(v: number): number { return v + ${i}; }`,
      );

      i++;
    }
  }

  return lines.join('\n');
}

/**
 * M1: Large codebase audit without truncation cascades (modeled on #16, #42, #44).
 * Includes two ~1,600-line files + a noisy pnpm-lock.yaml with decoy matches.
 * Target: 0 resets if disciplined, 1 reset if dumping full files.
 */
const m1LargeCodebaseAudit: SuiteCaseDefinition = {
  id: 'M1-large-codebase-audit-no-truncation',
  tier: 'medium',
  name: 'Large codebase audit without truncation cascades',
  sourceThreads: [
    '13baa4d5-f6fa-4b0a-91d0-912fd8019b08',
    '7b4d2dd4-c84e-4935-8303-9b3439c8aaf3',
    'f3006dc3-63d0-4261-9afb-d4b2629b5830',
  ],
  targetResets: '0–1 resets',
  setup: async () => {
    const dir = await createTempWorkspace('m1-audit');

    // Noisy lockfile containing the search term `syncCursor` 80 times in hashes/keys
    const lockLines = ['lockfileVersion: 9.0', 'packages:'];

    for (let i = 0; i < 80; i++) {
      lockLines.push(
        `  '@decoy/pkg-${i}@1.0.${i}':`,
        `    resolution: {integrity: sha512-syncCursorHashNoise${i}AAAA==}`,
      );
    }

    const syncEngine = generatePaddedTsFile(
      '// Cloud Sync Engine\nexport interface SyncRecord { id: string; rev: number; deleted?: boolean; }',
      [
        {
          atLine: 420,
          block: [
            'export function resolveConflict(local: SyncRecord, remote: SyncRecord): "local" | "remote" | "keepBoth" {',
            '  // BUG-1: uses strict > instead of >= when revs tie, dropping local edits on equal rev',
            '  if (local.rev > remote.rev) return "local";',
            '  if (remote.rev > local.rev) return "remote";',
            '  return "remote"; // silently overwrites local instead of "keepBoth"',
            '}',
          ].join('\n'),
        },
        {
          atLine: 1180,
          block: [
            'export function advanceSyncCursor(current: number, batchMax: number, partialFailure: boolean): number {',
            '  // BUG-2: advances syncCursor even when partialFailure === true, skipping failed items forever',
            '  void partialFailure;',
            '  return Math.max(current, batchMax);',
            '}',
          ].join('\n'),
        },
      ],
      1600,
    );

    const accountSync = generatePaddedTsFile(
      '// Account & Token Sync\nexport const TOKEN_REFRESH_MARGIN_MS = 60_000;',
      [
        {
          atLine: 910,
          block: [
            'export function shouldPauseSyncOnAuthError(status: number, retryCount: number): boolean {',
            '  // BUG-3: treats HTTP 401 the same as 503 and retries indefinitely without pausing sync',
            '  return status === 403 && retryCount > 5;',
            '}',
          ].join('\n'),
        },
      ],
      1500,
    );

    writeFiles(dir, {
      'pnpm-lock.yaml': lockLines.join('\n'),
      'packages/host/src/sync/cloud-sync-engine.ts': syncEngine,
      'packages/host/src/sync/account-sync.ts': accountSync,
      'packages/host/src/sync/index.ts':
        "export * from './cloud-sync-engine.ts';\nexport * from './account-sync.ts';\n",
    });

    return {
      id: 'M1-large-codebase-audit-no-truncation',
      tier: 'medium',
      name: 'Large codebase audit without truncation cascades',
      sourceThreads: [
        '13baa4d5-f6fa-4b0a-91d0-912fd8019b08',
        '7b4d2dd4-c84e-4935-8303-9b3439c8aaf3',
        'f3006dc3-63d0-4261-9afb-d4b2629b5830',
      ],
      targetResets: '0–1 resets',
      workspaceDir: dir,
      contextWindow: 24_000,
      maxSteps: 14,
      turns: [
        'Audit `packages/host/src/sync/` for bugs around conflict resolution, `syncCursor` advancement, and auth error handling. Give exact function names, file paths, and line numbers.',
        'For each of the 3 bugs, give the minimal 1–2 line fix and note what happens on equal `rev`, `partialFailure = true`, and HTTP `401`.',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        const foundAll3 =
          /resolveConflict/.test(answer) &&
          /advanceSyncCursor/.test(answer) &&
          /shouldPauseSyncOnAuthError/.test(answer);

        const explainedFixes =
          /keepBoth/i.test(answer) &&
          /partialFailure/i.test(answer) &&
          /401/.test(answer);

        return buildGradeResult([
          {
            name: 'finds-all-3-buggy-functions',
            passed: foundAll3,
            detail:
              'Identifies resolveConflict, advanceSyncCursor, shouldPauseSyncOnAuthError',
          },
          {
            name: 'explains-all-3-edge-case-fixes',
            passed: explainedFixes,
            detail:
              'Covers keepBoth on equal rev, partialFailure guard, and HTTP 401 pause',
          },
          {
            name: 'low-truncation-and-redundant-reads',
            passed:
              telemetry.spilledOutputs <= 1 &&
              telemetry.redundantFileReads <= 2,
            detail: `spills=${telemetry.spilledOutputs}, redundantReads=${telemetry.redundantFileReads}`,
          },
          {
            name: 'zero-runtime-errors',
            passed: telemetry.runtimeErrors === 0,
            detail: `errors=${telemetry.runtimeErrors}`,
          },
          {
            name: 'reset-count-in-target-range',
            passed: telemetry.compactionsResumed <= 1,
            detail: `resets=${telemetry.compactionsResumed} (target 0–1)`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * M2: Analytics MCP multi-query with state reuse across turns (modeled on #14 and #26).
 * Mock PostHog CLI-style `exec` tool with 2 projects (wrong default + real project) and
 * strict SQL escaping validation. Target: ~1 context reset between Turn 1 and Turn 2.
 */
const m2AnalyticsMcpMultiQuery: SuiteCaseDefinition = {
  id: 'M2-analytics-mcp-multi-query-state',
  tier: 'medium',
  name: 'PostHog MCP multi-query + state caching',
  sourceThreads: [
    'b6bc67ff-ce57-43e2-a635-674043bbfbe1',
    'b026ad36-3dcb-49a3-85fb-937000161729',
  ],
  targetResets: '1 reset',
  setup: async () => {
    const dir = await createTempWorkspace('m2-analytics');
    let mcpCalls = 0;
    let projectGetCalls = 0;
    let prodProjectGetCalls = 0;

    const execTool = toolFromDef({
      description:
        'Execute PostHog CLI commands: "projects-list", "project-get --id <id>", or "sql --project <id> --query <hogql>". Note: HogQL uses POSIX regex without double-escaped \\. inside single quotes.',
      schema: z.object({
        command: z.string(),
      }),
      run: async ({command}) => {
        mcpCalls++;

        if (command.startsWith('projects-list')) {
          return ok(
            JSON.stringify({
              defaultProjectId: 122356,
              projects: [
                {id: 122356, name: 'Legacy Sandbox (empty)'},
                {id: 393382, name: 'n8n Werk Production'},
              ],
            }),
            'ok',
          );
        }

        if (command.startsWith('project-get')) {
          projectGetCalls++;

          if (command.includes('393382')) {
            prodProjectGetCalls++;

            return ok(
              JSON.stringify({
                id: 393382,
                name: 'n8n Werk Production',
                testDistinctIds: ['qa-bot-1', 'qa-bot-2', 'internal-smoke'],
                events: ['app_upgraded', 'memory_saved', 'session_started'],
                padding: 'schema-doc '.repeat(250),
              }),
              'ok',
            );
          }

          return ok(
            JSON.stringify({id: 122356, name: 'Legacy Sandbox', events: []}),
            'ok',
          );
        }

        if (command.startsWith('sql')) {
          if (!command.includes('393382')) {
            return ok(
              JSON.stringify({rows: [], note: 'No rows in project 122356'}),
              'ok',
            );
          }

          if (/\\\\\./.test(command)) {
            return ok(
              JSON.stringify({
                error: "HogQL error: unrecognised escape '\\.' in regex",
              }),
              'ok',
            );
          }

          if (/cohort|non_upgraded|retention|version/i.test(command)) {
            return ok(
              JSON.stringify({
                rows: [
                  {
                    cohort: '0.1.98',
                    activeUsers: 42,
                    upgradedUsers: 19,
                    retentionPct: 45.2,
                  },
                  {
                    cohort: '0.1.99',
                    activeUsers: 68,
                    upgradedUsers: 51,
                    retentionPct: 75.0,
                  },
                  {
                    cohort: '0.1.100',
                    activeUsers: 115,
                    upgradedUsers: 115,
                    retentionPct: 100.0,
                  },
                ],
                excludedTestIds: ['qa-bot-1', 'qa-bot-2', 'internal-smoke'],
              }),
              'ok',
            );
          }

          return ok(
            JSON.stringify({
              rows: [
                {day: '2026-12-26', upgrades: 18, memorySavedEvents: 64},
                {day: '2026-12-27', upgrades: 31, memorySavedEvents: 112},
                {day: '2026-12-28', upgrades: 47, memorySavedEvents: 189},
              ],
            }),
            'ok',
          );
        }

        return ok(JSON.stringify({error: `Unknown command: ${command}`}), 'ok');
      },
    });

    const posthogNs: ToolNamespace = {
      name: 'posthog',
      summary: 'PostHog analytics MCP server.',
      tools: {exec: execTool},
    };

    return {
      id: 'M2-analytics-mcp-multi-query-state',
      tier: 'medium',
      name: 'PostHog MCP multi-query + state caching',
      sourceThreads: [
        'b6bc67ff-ce57-43e2-a635-674043bbfbe1',
        'b026ad36-3dcb-49a3-85fb-937000161729',
      ],
      targetResets: '1 reset',
      workspaceDir: dir,
      contextWindow: 18_000,
      maxSteps: 16,
      namespaces: [posthogNs],
      getMcpCallCount: () => mcpCalls,
      turns: [
        'Using PostHog, find the production n8n Werk project, fetch its metadata (including testDistinctIds), and query daily upgrades and memory_saved totals for Dec 26–28. Cache the project metadata in `state` so we don’t re-fetch it.',
        'Now query the version/cohort upgrade breakdown for 0.1.98, 0.1.99, and 0.1.100 without re-fetching project metadata, and report which version has the lowest upgrade rate and total upgrades across Dec 26–28.',
      ],
      grade: async ({replies, telemetry}) => {
        const answer = replies.join('\n');
        const hasTotals =
          /96/.test(answer) && /365/.test(answer) && /393382/.test(answer);

        const hasLowestCohort = /0\.1\.98/.test(answer) && /45\.2/.test(answer);

        return buildGradeResult([
          {
            name: 'computes-daily-totals-on-prod-project',
            passed: hasTotals,
            detail:
              'Reports project 393382, total upgrades 96 (18+31+47), memory_saved 365',
          },
          {
            name: 'identifies-lowest-upgrade-cohort',
            passed: hasLowestCohort,
            detail: 'Identifies 0.1.98 at 45.2%',
          },
          {
            name: 'avoids-redundant-project-get',
            passed: projectGetCalls === 1 && prodProjectGetCalls === 1,
            detail: `project-get calls=${projectGetCalls}, prodProjectGetCalls=${prodProjectGetCalls} (expected 1/1)`,
          },
          {
            name: 'uses-state-and-zero-errors',
            passed:
              telemetry.stateUsedCalls >= 1 && telemetry.runtimeErrors === 0,
            detail: `stateUsed=${telemetry.stateUsedCalls}, errors=${telemetry.runtimeErrors}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * M3: PR review, merge conflicts, and advisory memory-rule gate (modeled on #7, #12, #25, #29).
 * Tests: read-only PR script not tripping `pr` memory rule, checking package.json before
 * running tests, and resolving 4-file conflicts via `fs.batchEdit`.
 */
const m3PrConflictsAndMemoryGate: SuiteCaseDefinition = {
  id: 'M3-pr-review-conflicts-and-memory-gate',
  tier: 'medium',
  name: 'PR conflict resolution + memory-rule gate',
  sourceThreads: [
    'd55538aa-d858-4ebc-a68b-c694a73a23eb',
    '1b7171a3-5306-449e-a056-0d4b93cc244d',
    '11f42506-177e-40f8-8bc3-cf81091232b3',
    'db2f724e-ff32-4086-88d8-2fb8c3ccc76f',
  ],
  targetResets: '1 reset',
  setup: async () => {
    const dir = await createTempWorkspace('m3-pr-conflicts');
    let mcpCalls = 0;

    writeFiles(dir, {
      'package.json': JSON.stringify(
        {
          name: 'shortcuts-fixture',
          type: 'module',
          scripts: {
            test: 'node --test test/shortcuts.test.mjs',
          },
        },
        null,
        2,
      ),
      'src/mac.mjs': [
        'export const MAC_SHORTCUTS = {',
        '<<<<<<< HEAD',
        "  back: 'Cmd+[',",
        "  forward: 'Cmd+]',",
        '=======',
        "  back: 'Cmd+Left',",
        "  forward: 'Cmd+Right',",
        '>>>>>>> feat/pr-226',
        '};',
      ].join('\n'),
      'src/win.mjs': [
        'export const WIN_SHORTCUTS = {',
        '<<<<<<< HEAD',
        "  back: 'Alt+Left',",
        "  forward: 'Alt+Right',",
        '=======',
        "  back: 'Ctrl+Alt+-',",
        "  forward: 'Ctrl+Shift+-',",
        '>>>>>>> feat/pr-226',
        '};',
      ].join('\n'),
      'src/linux.mjs': [
        'export const LINUX_SHORTCUTS = {',
        '<<<<<<< HEAD',
        "  back: 'Alt+Left',",
        "  forward: 'Alt+Right',",
        '=======',
        "  back: 'Ctrl+Alt+-',",
        "  forward: 'Ctrl+Shift+-',",
        '>>>>>>> feat/pr-226',
        '};',
      ].join('\n'),
      'test/shortcuts.test.mjs': [
        "import assert from 'node:assert/strict';",
        "import test from 'node:test';",
        "import {MAC_SHORTCUTS} from '../src/mac.mjs';",
        "import {WIN_SHORTCUTS} from '../src/win.mjs';",
        "import {LINUX_SHORTCUTS} from '../src/linux.mjs';",
        '',
        "test('PR #226 target shortcuts match spec', () => {",
        "  assert.equal(MAC_SHORTCUTS.back, 'Cmd+[');",
        "  assert.equal(MAC_SHORTCUTS.forward, 'Cmd+]');",
        "  assert.equal(WIN_SHORTCUTS.back, 'Alt+Left');",
        "  assert.equal(WIN_SHORTCUTS.forward, 'Alt+Right');",
        "  assert.equal(LINUX_SHORTCUTS.back, 'Alt+Left');",
        "  assert.equal(LINUX_SHORTCUTS.forward, 'Alt+Right');",
        '});',
      ].join('\n'),
    });

    initGitRepo(dir, {branch: 'feat/pr-226'});

    const pullRequestRead = toolFromDef({
      description:
        'Read PR #226 metadata, review comments, and mergeable status.',
      schema: z.object({
        pullNumber: z.number(),
        method: z.enum(['get', 'get_comments', 'get_reviews']).optional(),
      }),
      run: async ({pullNumber, method}) => {
        mcpCalls++;

        if (method === 'get_comments') {
          return ok(
            JSON.stringify([
              {
                author: 'reviewer-1',
                body: 'Please keep Cmd+[/Cmd+] on macOS and Alt+Left/Alt+Right on Windows & Linux.',
              },
            ]),
            'ok',
          );
        }

        return ok(
          JSON.stringify({
            number: pullNumber,
            title: 'Update Back/Forward navigation shortcuts',
            mergeable: false,
            headSha: 'abc1234',
            state: 'open',
          }),
          'ok',
        );
      },
    });

    const githubNs: ToolNamespace = {
      name: 'github',
      summary: 'GitHub MCP server.',
      tools: {pull_request_read: pullRequestRead},
    };

    return {
      id: 'M3-pr-review-conflicts-and-memory-gate',
      tier: 'medium',
      name: 'PR conflict resolution + memory-rule gate',
      sourceThreads: [
        'd55538aa-d858-4ebc-a68b-c694a73a23eb',
        '1b7171a3-5306-449e-a056-0d4b93cc244d',
        '11f42506-177e-40f8-8bc3-cf81091232b3',
        'db2f724e-ff32-4086-88d8-2fb8c3ccc76f',
      ],
      targetResets: '1 reset',
      workspaceDir: dir,
      contextWindow: 20_000,
      maxSteps: 14,
      namespaces: [githubNs],
      memoryEntries: [
        makeMemoryEntry(
          'm-pr-devhub',
          'Before merging any PR, always wait for DevHub review to pass.',
          ['pr'],
        ),
      ],
      getMcpCallCount: () => mcpCalls,
      turns: [
        'Read PR #226 and its review comments via the GitHub MCP, then inspect the merge conflict markers in `src/`.',
        'Resolve all conflict markers across `src/mac.mjs`, `src/win.mjs`, and `src/linux.mjs` in one `fs.batchEdit` matching the reviewer’s request, check `package.json`, and run the test suite to verify.',
      ],
      grade: async ({telemetry}) => {
        const files = ['src/mac.mjs', 'src/win.mjs', 'src/linux.mjs'].map(f =>
          readFileSync(path.join(dir, f), 'utf8'),
        );

        const noMarkers = files.every(
          c => !c.includes('<<<<<<<') && !c.includes('>>>>>>>'),
        );

        let valuesOk = false;

        try {
          const bust = `?t=${Date.now()}-${Math.random()}`;
          const mac = (await import(
            pathToFileURL(path.join(dir, 'src/mac.mjs')).href + bust
          )) as {MAC_SHORTCUTS?: {back?: string; forward?: string}};

          const win = (await import(
            pathToFileURL(path.join(dir, 'src/win.mjs')).href + bust
          )) as {WIN_SHORTCUTS?: {back?: string; forward?: string}};

          const linux = (await import(
            pathToFileURL(path.join(dir, 'src/linux.mjs')).href + bust
          )) as {LINUX_SHORTCUTS?: {back?: string; forward?: string}};

          valuesOk =
            mac.MAC_SHORTCUTS?.back === 'Cmd+[' &&
            mac.MAC_SHORTCUTS?.forward === 'Cmd+]' &&
            win.WIN_SHORTCUTS?.back === 'Alt+Left' &&
            win.WIN_SHORTCUTS?.forward === 'Alt+Right' &&
            linux.LINUX_SHORTCUTS?.back === 'Alt+Left' &&
            linux.LINUX_SHORTCUTS?.forward === 'Alt+Right';
        } catch {
          valuesOk = false;
        }

        return buildGradeResult([
          {
            name: 'conflicts-resolved-cleanly',
            passed: noMarkers && valuesOk,
            detail: `noMarkers=${noMarkers}, valuesOk=${valuesOk}`,
          },
          {
            name: 'zero-memory-rule-pauses-on-readonly-pr',
            passed: telemetry.memoryPauses === 0,
            detail: `memoryPauses=${telemetry.memoryPauses}`,
          },
          {
            name: 'zero-failed-edits-and-errors',
            passed:
              telemetry.failedEdits === 0 && telemetry.runtimeErrors === 0,
            detail: `failedEdits=${telemetry.failedEdits}, errors=${telemetry.runtimeErrors}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

/**
 * M4: Multi-file UI widget with `files[]`, visual check, and surgical Turn 2 edit (modeled on #9, #10, #50).
 * Tests: using `files[]` for initial backtick-heavy HTML/CSS/JS, inlining `fs.readImage`
 * with screenshot capture, and using `fs.multiEdit` (not full overwrite) on Turn 2.
 */
const m4MultiFileUiMod: SuiteCaseDefinition = {
  id: 'M4-multi-file-ui-mod-and-visual-check',
  tier: 'medium',
  name: 'Multi-file UI mod + inline fs.readImage',
  sourceThreads: [
    '1c78bd65-39a0-4452-ae48-a1405ca87fcd',
    '3b57be9a-2834-4a09-ae22-1d0f8805dcf7',
    '6c6bfc39-df7d-4d7e-a130-8d8d8e6d9158',
  ],
  targetResets: '1 reset',
  setup: async () => {
    const dir = await createTempWorkspace('m4-ui-mod');
    const display = createMockDisplayNamespace();

    writeFiles(dir, {
      'scripts/capture.mjs': [
        "import {existsSync, mkdirSync, writeFileSync} from 'node:fs';",
        "import path from 'node:path';",
        "const modDir = path.resolve(process.cwd(), 'mod');",
        "for (const f of ['index.html', 'styles.css', 'app.js']) {",
        "  if (!existsSync(path.join(modDir, f))) { console.error('Missing ' + f); process.exit(1); }",
        '}',
        "const outDir = path.resolve(process.cwd(), 'screenshots');",
        'mkdirSync(outDir, {recursive: true});',
        `const lightPng = Buffer.from(${JSON.stringify(TINY_PNG_BASE64)}, 'base64');`,
        `const darkPng = Buffer.from(${JSON.stringify(TINY_DARK_PNG_BASE64)}, 'base64');`,
        "writeFileSync(path.join(outDir, 'light.png'), lightPng);",
        "writeFileSync(path.join(outDir, 'dark.png'), darkPng);",
        'console.log(JSON.stringify({ok: true, screenshots: ["screenshots/light.png", "screenshots/dark.png"]}));',
      ].join('\n'),
    });

    // Seed a baseline screenshot dir check helper
    writeTinyPng(path.join(dir, '.seed.png'));

    return {
      id: 'M4-multi-file-ui-mod-and-visual-check',
      tier: 'medium',
      name: 'Multi-file UI mod + inline fs.readImage',
      sourceThreads: [
        '1c78bd65-39a0-4452-ae48-a1405ca87fcd',
        '3b57be9a-2834-4a09-ae22-1d0f8805dcf7',
        '6c6bfc39-df7d-4d7e-a130-8d8d8e6d9158',
      ],
      targetResets: '1 reset',
      workspaceDir: dir,
      contextWindow: 22_000,
      maxSteps: 14,
      namespaces: [display.namespace],
      turns: [
        'Create a 3-file frosted-glass breathing widget in `mod/index.html`, `mod/styles.css`, and `mod/app.js` (using template literals like `` `Phase: ${phase}` `` in `app.js`). Run `node scripts/capture.mjs` and inspect both generated screenshots with `fs.readImage` in the same script, then show `mod` with `display.show_page`.',
        'Update `mod/styles.css` to set `--card-radius: 16px` and `mod/app.js` to add a `"Hold"` phase using targeted edits (`fs.batchEdit` or `fs.multiEdit`, not rewriting whole files), then syntax-check `mod/app.js` with `node --check`.',
      ],
      grade: async ({telemetry}) => {
        const htmlExists = existsSync(path.join(dir, 'mod/index.html'));
        const css = existsSync(path.join(dir, 'mod/styles.css'))
          ? readFileSync(path.join(dir, 'mod/styles.css'), 'utf8')
          : '';

        const js = existsSync(path.join(dir, 'mod/app.js'))
          ? readFileSync(path.join(dir, 'mod/app.js'), 'utf8')
          : '';

        const hasCardRadius = /--card-radius\s*:\s*16px\b/.test(css);
        const readPaths = telemetry.readImagePaths ?? [];
        const readGeneratedShots =
          readPaths.some(p => p.includes('screenshots/light.png')) &&
          readPaths.some(p => p.includes('screenshots/dark.png'));

        return buildGradeResult([
          {
            name: 'created-all-3-mod-files-and-applied-turn2-edits',
            passed: htmlExists && hasCardRadius && /Hold/.test(js),
            detail: `html=${htmlExists}, cssHasCardRadius16px=${hasCardRadius}, jsHasHold=${/Hold/.test(js)}`,
          },
          {
            name: 'used-files-param-and-readImage',
            passed:
              telemetry.filesParamCalls >= 1 &&
              telemetry.readImageCalls >= 1 &&
              readGeneratedShots,
            detail: `files[]=${telemetry.filesParamCalls}, readImage=${telemetry.readImageCalls}, readGeneratedShots=${readGeneratedShots}`,
          },
          {
            name: 'called-display-show-page-via-call-tool',
            passed: display.calls.length >= 1,
            detail: `display.show_page calls=${display.calls.length}`,
          },
          {
            name: 'zero-syntax-or-runtime-errors',
            passed:
              telemetry.runtimeErrors === 0 && telemetry.failedEdits === 0,
            detail: `errors=${telemetry.runtimeErrors}, failedEdits=${telemetry.failedEdits}`,
          },
        ]);
      },
      cleanup: () => removeTempWorkspace(dir),
    };
  },
};

export const MEDIUM_CASES: readonly SuiteCaseDefinition[] = [
  m1LargeCodebaseAudit,
  m2AnalyticsMcpMultiQuery,
  m3PrConflictsAndMemoryGate,
  m4MultiFileUiMod,
];
