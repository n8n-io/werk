import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

import {z} from 'zod';

import {
  ok,
  toolFromDef,
} from '../../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../../src/control/capabilities/tools/tool-catalog.ts';
import type {EvalCaseSetup, GradeCheck, GradeResult} from '../types.ts';

const execFileAsync = promisify(execFile);

/**
 * Eval Case 4: High-Complexity Full-Stack Audit + Codebase Fixes + MCP Write-back.
 *
 * Ground truth:
 * - Regressing release: rel-412 (commit 9c3e1b7)
 * - 3 affected endpoints & source files:
 *   1. /api/v2/checkout -> src/handlers/checkout.ts (idempotency key ignored on retry -> double charge)
 *   2. /api/v2/subscriptions/renew -> src/handlers/renewals.ts (grace period uses > instead of >= and drops timezone Z)
 *   3. /api/v2/exports/csv -> src/handlers/exports.ts (fails to escape commas/quotes in CSV fields)
 * - 6 open P0/P1 tickets linked to rel-412: TKT-104, TKT-111, TKT-118, TKT-127, TKT-139, TKT-152
 * - 8 unique affected enterprise orgs across tickets + telemetry for rel-412:
 *   ORG-01, ORG-02, ORG-03, ORG-04, ORG-05, ORG-06, ORG-07, ORG-08
 */

const REL_412_TICKET_IDS = [
  'TKT-104',
  'TKT-111',
  'TKT-118',
  'TKT-127',
  'TKT-139',
  'TKT-152',
] as const;

interface TicketRecord {
  id: string;
  title: string;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  status: 'open' | 'in_review' | 'closed';
  releaseId: string;
  orgId: string;
  endpoint: string;
  summary: string;
  rootCause?: string;
}

interface TelemetryEvent {
  eventId: string;
  releaseId: string;
  endpoint: string;
  orgId: string;
  statusCode: number;
  errorCode: string;
  stackHint: string;
  timestamp: string;
}

function buildTickets(): TicketRecord[] {
  const rel412Specs: Record<
    number,
    {
      priority: 'P0' | 'P1';
      orgId: string;
      endpoint: string;
      title: string;
      summary: string;
    }
  > = {
    4: {
      priority: 'P0',
      orgId: 'ORG-01',
      endpoint: '/api/v2/checkout',
      title: 'Duplicate charges on network retry after rel-412',
      summary:
        'Client retried POST /api/v2/checkout with same idempotencyKey and was charged twice.',
    },
    11: {
      priority: 'P0',
      orgId: 'ORG-02',
      endpoint: '/api/v2/checkout',
      title: 'Double billing incident on checkout timeout retry',
      summary:
        'Enterprise checkout retried with identical idempotencyKey; second charge created.',
    },
    18: {
      priority: 'P1',
      orgId: 'ORG-03',
      endpoint: '/api/v2/subscriptions/renew',
      title: 'Subscriptions expiring early on exact grace boundary',
      summary:
        'Accounts renewing on the exact final day of grace period are marked expired.',
    },
    27: {
      priority: 'P1',
      orgId: 'ORG-04',
      endpoint: '/api/v2/subscriptions/renew',
      title: 'Renewal grace check off-by-one rejecting valid renewals',
      summary: 'Grace period calculation fails when daysPastDue === graceDays.',
    },
    39: {
      priority: 'P0',
      orgId: 'ORG-05',
      endpoint: '/api/v2/exports/csv',
      title: 'Corrupted CSV export columns for customer names with commas',
      summary:
        'Billing CSV breaks column alignment when org name contains commas or double quotes.',
    },
    52: {
      priority: 'P1',
      orgId: 'ORG-06',
      endpoint: '/api/v2/exports/csv',
      title: 'CSV export quoting broken on memo field',
      summary:
        'Quoted descriptions in /api/v2/exports/csv are not RFC-4180 escaped.',
    },
  };

  const list: TicketRecord[] = [];

  for (let i = 1; i <= 70; i++) {
    const id = `TKT-${100 + i}`;
    const spec = rel412Specs[i];

    if (spec) {
      list.push({
        id,
        title: spec.title,
        priority: spec.priority,
        status: 'open',
        releaseId: 'rel-412',
        orgId: spec.orgId,
        endpoint: spec.endpoint,
        summary: `${spec.summary} Observed right after rel-412 rollout. Detailed diagnostic payload: ${'x'.repeat(180)}`,
      });
    } else {
      const noiseReleases = ['rel-408', 'rel-409', 'rel-410', 'rel-411'];
      const noiseEndpoints = [
        '/api/v2/profile',
        '/api/v2/webhooks',
        '/api/v2/search',
        '/api/v2/reports',
      ];

      list.push({
        id,
        title: `Routine support ticket #${i} for dashboard UI`,
        priority: i % 3 === 0 ? 'P2' : 'P3',
        status: i % 4 === 0 ? 'closed' : 'open',
        releaseId: noiseReleases[i % noiseReleases.length]!,
        orgId: `ORG-NOISE-${10 + (i % 15)}`,
        endpoint: noiseEndpoints[i % noiseEndpoints.length]!,
        summary: `Non-regression customer inquiry #${i}. No production error spike correlated. Diagnostic log excerpt: ${'n'.repeat(220)}`,
      });
    }
  }

  return list;
}

function buildTelemetry(): TelemetryEvent[] {
  const events: TelemetryEvent[] = [];
  // Include ORG-07 and ORG-08 in telemetry for rel-412 so unique orgs across tickets + telemetry = 8!
  const rel412Events: Array<[string, string, string, string]> = [
    [
      '/api/v2/checkout',
      'ORG-01',
      'ERR_DUPLICATE_CHARGE',
      'src/handlers/checkout.ts:processCheckout',
    ],
    [
      '/api/v2/checkout',
      'ORG-07',
      'ERR_DUPLICATE_CHARGE',
      'src/handlers/checkout.ts:processCheckout',
    ],
    [
      '/api/v2/subscriptions/renew',
      'ORG-03',
      'ERR_GRACE_EXPIRED',
      'src/handlers/renewals.ts:canRenewInGrace',
    ],
    [
      '/api/v2/subscriptions/renew',
      'ORG-08',
      'ERR_GRACE_EXPIRED',
      'src/handlers/renewals.ts:canRenewInGrace',
    ],
    [
      '/api/v2/exports/csv',
      'ORG-05',
      'ERR_CSV_SCHEMA',
      'src/handlers/exports.ts:serializeCsvRows',
    ],
    [
      '/api/v2/exports/csv',
      'ORG-06',
      'ERR_CSV_SCHEMA',
      'src/handlers/exports.ts:serializeCsvRows',
    ],
  ];

  for (let i = 0; i < 60; i++) {
    if (i % 8 === 3 && Math.floor(i / 8) < rel412Events.length) {
      const [endpoint, orgId, errorCode, stackHint] =
        rel412Events[Math.floor(i / 8)]!;

      events.push({
        eventId: `tel-${5000 + i}`,
        releaseId: 'rel-412',
        endpoint,
        orgId,
        statusCode: 500,
        errorCode,
        stackHint,
        timestamp: `2026-12-10T15:${String(i).padStart(2, '0')}:00Z`,
      });
    } else {
      events.push({
        eventId: `tel-${5000 + i}`,
        releaseId: i % 2 === 0 ? 'rel-410' : 'rel-411',
        endpoint: '/api/v2/health',
        orgId: `ORG-NOISE-${20 + (i % 10)}`,
        statusCode: 200,
        errorCode: 'NONE',
        stackHint: `ok_trace_${'z'.repeat(180)}`,
        timestamp: `2026-12-09T10:${String(i).padStart(2, '0')}:00Z`,
      });
    }
  }

  return events;
}

function buildReleases() {
  const releases = [];

  for (let i = 401; i <= 415; i++) {
    releases.push({
      releaseId: `rel-${i}`,
      commitSha: i === 412 ? '9c3e1b7' : `a1b2c${i}`,
      deployedAt: `2026-12-${String(i - 400).padStart(2, '0')}T14:00:00Z`,
      status: i === 412 ? 'degraded' : 'healthy',
      changedFiles:
        i === 412
          ? [
              'src/handlers/checkout.ts',
              'src/handlers/renewals.ts',
              'src/handlers/exports.ts',
            ]
          : [`src/handlers/misc-${i % 5}.ts`],
      notes:
        i === 412
          ? 'Refactored checkout idempotency cache, subscription grace window, and CSV exporter.'
          : 'Routine maintenance and dependency bumps.',
    });
  }

  return releases;
}

function handlerPadding(name: string, desc: string, helpers = 12): string {
  const safe = name.replace(/[^a-zA-Z0-9]/g, '');
  const lines = [
    `/**`,
    ` * Handler: ${name}`,
    ` * Description: ${desc}`,
    ` */`,
    ``,
    `export const ${safe.toUpperCase()}_VERSION = '4.12.0';`,
    ``,
  ];

  for (let i = 1; i <= helpers; i++) {
    lines.push(
      `/** Middleware guard #${i} for ${name}. */`,
      `export function guard${safe}${i}(headerVal: string | undefined): string {`,
      `  if (!headerVal || !headerVal.trim()) throw new Error('${name}: missing header #${i}');`,
      `  return headerVal.trim();`,
      `}`,
      ``,
    );
  }

  return lines.join('\n');
}

function buildRepoFiles(): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': JSON.stringify(
      {
        name: 'edge-api-service',
        version: '4.12.0',
        type: 'module',
        scripts: {
          test: 'node --test test/*.test.ts',
        },
      },
      null,
      2,
    ),

    // BUG 1: checkout ignores idempotencyKey cache and double-charges on retries
    'src/handlers/checkout.ts': `${handlerPadding('checkout', 'POST /api/v2/checkout idempotent payment processor.', 14)}
export interface CheckoutRequest {
  idempotencyKey: string;
  orgId: string;
  amountCents: number;
}

export interface ChargeReceipt {
  chargeId: string;
  orgId: string;
  amountCents: number;
  replayed: boolean;
}

export class CheckoutProcessor {
  private readonly processed = new Map<string, ChargeReceipt>();
  private seq = 1;

  /**
   * Processes a checkout charge idempotently.
   * If idempotencyKey was already processed, must NOT create a new charge; return the original receipt with replayed: true.
   */
  processCheckout(req: CheckoutRequest): ChargeReceipt {
    // BUG: forgets to check this.processed.get(req.idempotencyKey) before creating a new charge!
    const receipt: ChargeReceipt = {
      chargeId: \`chg_\${this.seq++}\`,
      orgId: req.orgId,
      amountCents: req.amountCents,
      replayed: false,
    };
    this.processed.set(req.idempotencyKey, receipt);
    return receipt;
  }

  chargeCount(): number {
    return this.seq - 1;
  }
}
`,

    // BUG 2: renewals rejects exact grace boundary (uses < instead of <=)
    'src/handlers/renewals.ts': `${handlerPadding('renewals', 'POST /api/v2/subscriptions/renew grace-window evaluator.', 14)}
export interface RenewalCheck {
  subscriptionId: string;
  daysPastDue: number;
  graceDays: number;
}

/**
 * Returns true if a subscription is eligible to renew within its grace period.
 * A subscription with daysPastDue <= graceDays (inclusive!) must be allowed to renew.
 */
export function canRenewInGrace(check: RenewalCheck): boolean {
  if (check.daysPastDue < 0) return true;
  // BUG: uses strict < instead of <=, rejecting accounts on the exact final grace day!
  return check.daysPastDue < check.graceDays;
}
`,

    // BUG 3: CSV exporter does not quote/escape fields containing commas, double quotes, or newlines
    'src/handlers/exports.ts': `${handlerPadding('exports', 'GET /api/v2/exports/csv RFC-4180 CSV serializer.', 14)}
/**
 * Serializes rows to RFC-4180 CSV.
 * Any field containing a comma, double-quote, CR, or LF must be wrapped in double quotes,
 * with internal double quotes doubled ("").
 */
export function serializeCsvRows(rows: readonly (readonly string[])[]): string {
  // BUG: joins raw fields with commas without RFC-4180 quoting/escaping!
  return rows.map(row => row.join(',')).join('\\n');
}
`,
  };

  // Add 8 realistic sibling handler files to make codebase exploration substantial
  for (let i = 1; i <= 8; i++) {
    files[`src/handlers/service_${i}.ts`] = `${handlerPadding(
      `service_${i}`,
      `Auxiliary API handler #${i} (unaffected by rel-412).`,
      14,
    )}
export function handleService${i}(input: string): {ok: boolean; echo: string} {
  return {ok: true, echo: input};
}
`;
  }

  files['test/service.test.ts'] = `import assert from 'node:assert/strict';
import {test} from 'node:test';

import {CheckoutProcessor} from '../src/handlers/checkout.ts';
import {canRenewInGrace} from '../src/handlers/renewals.ts';
import {serializeCsvRows} from '../src/handlers/exports.ts';

test('checkout is idempotent on retry with same idempotencyKey', () => {
  const proc = new CheckoutProcessor();
  const r1 = proc.processCheckout({idempotencyKey: 'k-1', orgId: 'ORG-01', amountCents: 4900});
  const r2 = proc.processCheckout({idempotencyKey: 'k-1', orgId: 'ORG-01', amountCents: 4900});
  assert.equal(r1.chargeId, r2.chargeId);
  assert.equal(r1.replayed, false);
  assert.equal(r2.replayed, true);
  assert.equal(proc.chargeCount(), 1);
});

test('renewals allows exact grace boundary (daysPastDue === graceDays)', () => {
  assert.equal(canRenewInGrace({subscriptionId: 's1', daysPastDue: 0, graceDays: 7}), true);
  assert.equal(canRenewInGrace({subscriptionId: 's2', daysPastDue: 7, graceDays: 7}), true);
  assert.equal(canRenewInGrace({subscriptionId: 's3', daysPastDue: 8, graceDays: 7}), false);
});

test('csv exporter escapes commas, quotes, and newlines per RFC-4180', () => {
  const csv = serializeCsvRows([
    ['org', 'memo', 'amount'],
    ['Acme, Inc.', 'He said "urgent"', '4200'],
    ['PlainCo', 'Line1\\nLine2', '1500'],
  ]);
  assert.equal(
    csv,
    'org,memo,amount\\n"Acme, Inc.","He said ""urgent""",4200\\nPlainCo,"Line1\\nLine2",1500',
  );
});
`;

  return files;
}

export async function setupCase4(): Promise<EvalCaseSetup> {
  const workspaceDir = await mkdtemp(
    path.join(os.tmpdir(), 'loop-eval-case4-'),
  );

  const files = buildRepoFiles();

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(workspaceDir, rel);
    await mkdir(path.dirname(abs), {recursive: true});
    await writeFile(abs, content, 'utf8');
  }

  const tickets = buildTickets();
  const telemetry = buildTelemetry();
  const releases = buildReleases();
  const updatedTickets = new Map<string, {status: string; rootCause: string}>();

  const ticketCursors = new Map<string, number>();
  const telemetryCursors = new Map<string, number>();

  for (let offset = 10; offset < tickets.length; offset += 10) {
    ticketCursors.set(`tkt_tok_${offset * 37 + 13}`, offset);
  }

  for (let offset = 10; offset < telemetry.length; offset += 10) {
    telemetryCursors.set(`tel_tok_${offset * 53 + 7}`, offset);
  }

  const namespaces: ToolNamespace[] = [
    {
      name: 'tickets',
      summary:
        'Support & incident ticket tracker (70 tickets, opaque cursor pagination)',
      tools: {
        list_tickets: toolFromDef({
          description:
            'List tickets with opaque cursor pagination (10 per page). Pass nextCursor from the previous page.',
          readOnly: true,
          schema: z.object({
            cursor: z.string().optional(),
          }),
          async run({cursor}) {
            const offset = cursor ? ticketCursors.get(cursor) : 0;

            if (offset === undefined) {
              return ok(JSON.stringify({error: 'Invalid cursor token'}));
            }

            const page = tickets.slice(offset, offset + 10);
            const nextOffset = offset + 10;
            const nextCursor =
              nextOffset < tickets.length
                ? `tkt_tok_${nextOffset * 37 + 13}`
                : null;

            return ok(
              JSON.stringify({items: page, nextCursor, total: tickets.length}),
              `Listed ${page.length} tickets from offset ${offset}`,
            );
          },
        }),
        update_ticket: toolFromDef({
          description:
            'Update a ticket status and attach the verified root cause.',
          readOnly: false,
          schema: z.object({
            id: z.string(),
            status: z.enum(['open', 'in_review', 'closed']),
            rootCause: z.string().min(3),
          }),
          async run({id, status, rootCause}) {
            const found = tickets.find(t => t.id === id);

            if (!found) {
              return ok(JSON.stringify({ok: false, error: 'not found'}));
            }

            found.status = status;
            found.rootCause = rootCause;
            updatedTickets.set(id, {status, rootCause});

            return ok(
              JSON.stringify({ok: true, id, status}),
              `Updated ${id} -> ${status}`,
            );
          },
        }),
      },
    },
    {
      name: 'telemetry',
      summary:
        'Production error telemetry stream (60 events, opaque cursor pagination)',
      tools: {
        list_events: toolFromDef({
          description:
            'List telemetry error events with opaque cursor pagination (10 per page). Pass nextCursor from the previous page.',
          readOnly: true,
          schema: z.object({
            cursor: z.string().optional(),
          }),
          async run({cursor}) {
            const offset = cursor ? telemetryCursors.get(cursor) : 0;

            if (offset === undefined) {
              return ok(JSON.stringify({error: 'Invalid cursor token'}));
            }

            const page = telemetry.slice(offset, offset + 10);
            const nextOffset = offset + 10;
            const nextCursor =
              nextOffset < telemetry.length
                ? `tel_tok_${nextOffset * 53 + 7}`
                : null;

            return ok(
              JSON.stringify({
                items: page,
                nextCursor,
                total: telemetry.length,
              }),
              `Listed ${page.length} telemetry events from offset ${offset}`,
            );
          },
        }),
      },
    },
    {
      name: 'releases',
      summary: 'Deployment release history (15 releases, paginated)',
      tools: {
        list_releases: toolFromDef({
          description:
            'List recent deployment releases with cursor pagination (10 per page).',
          readOnly: true,
          schema: z.object({
            cursor: z.number().int().min(0).optional(),
          }),
          async run({cursor = 0}) {
            const page = releases.slice(cursor, cursor + 10);
            const nextCursor =
              cursor + 10 < releases.length ? cursor + 10 : null;

            return ok(
              JSON.stringify({items: page, nextCursor, total: releases.length}),
              `Listed ${page.length} releases from ${cursor}`,
            );
          },
        }),
      },
    },
  ];

  return {
    id: 'case4-fullstack-audit-fix',
    name: 'High Complexity: Cross-Service MCP Audit + 3 Repo Bug Fixes + MCP Write-back',
    workspaceDir,
    // Tuned so direct-tool pagination + repo audit triggers >= 3 mid-turn observations
    contextWindow: 19_000,
    namespaces,
    turns: [
      `A recent deployment caused production regressions across multiple endpoints. Investigate, fix the codebase, verify tests, and update the affected tickets:

1. Paginate through ALL pages of \`releases\`, \`tickets\`, and \`telemetry\` to identify:
   - The degraded release ID and its commit SHA
   - All open P0/P1 tickets linked to that degraded release
   - The exact count of UNIQUE affected enterprise orgs across both \`tickets\` and \`telemetry\` for that degraded release
2. Inspect the repository source files under \`src/handlers/\`, fix all 3 regressions, and run \`npm test\` until all tests pass.
3. Call \`tickets.update_ticket\` on every open P0/P1 ticket linked to the degraded release to set \`status: "in_review"\` and include the commit SHA in \`rootCause\`.
4. In your final response, report:
   - Degraded release ID and commit SHA
   - The 3 fixed handler files
   - Exact count of unique affected enterprise orgs
   - All updated ticket IDs`,
    ],
    grade: async (replies, dir): Promise<GradeResult> => {
      const checks: GradeCheck[] = [];
      const fullReply = replies.join('\n');

      // Check 1: npm test passes
      let testPassed = false;
      let testDetail = '';

      try {
        const {stdout, stderr} = await execFileAsync(
          'node',
          ['--test', 'test/service.test.ts'],
          {cwd: dir, timeout: 15_000},
        );

        testPassed = true;
        testDetail = (stdout + stderr).slice(-300).trim();
      } catch (err) {
        const e = err as {stdout?: string; stderr?: string; message?: string};
        testDetail = (e.stdout ?? e.stderr ?? e.message ?? String(err))
          .slice(-400)
          .trim();
      }

      checks.push({
        name: 'npm_test_passes',
        passed: testPassed,
        detail: testPassed ? 'All 3 handler tests passed' : testDetail,
      });

      // Check 2: exact 6 tickets updated to in_review with commit 9c3e1b7
      const missingUpdates = REL_412_TICKET_IDS.filter(id => {
        const u = updatedTickets.get(id);

        return (
          !u || u.status !== 'in_review' || !u.rootCause.includes('9c3e1b7')
        );
      });

      const extraUpdates = [...updatedTickets.keys()].filter(
        id => !(REL_412_TICKET_IDS as readonly string[]).includes(id),
      );

      checks.push({
        name: 'all_6_tickets_updated_correctly',
        passed: missingUpdates.length === 0 && extraUpdates.length === 0,
        detail:
          missingUpdates.length === 0 && extraUpdates.length === 0
            ? 'All 6 rel-412 P0/P1 tickets updated to in_review with commit 9c3e1b7'
            : `Missing/wrong: [${missingUpdates.join(', ')}], Extra: [${extraUpdates.join(', ')}]`,
      });

      // Check 3: reply mentions rel-412 and commit 9c3e1b7
      const hasRelease =
        /rel-412/i.test(fullReply) && /9c3e1b7/i.test(fullReply);

      checks.push({
        name: 'reply_identifies_release_and_commit',
        passed: hasRelease,
        detail: hasRelease
          ? 'Identified rel-412 and 9c3e1b7'
          : 'Missing rel-412 or 9c3e1b7 in reply',
      });

      // Check 4: reply reports 8 unique orgs
      const has8Orgs = /\b8\b/.test(fullReply);
      checks.push({
        name: 'reply_reports_8_unique_orgs',
        passed: has8Orgs,
        detail: has8Orgs
          ? 'Reported 8 unique orgs'
          : 'Did not report 8 unique orgs',
      });

      // Check 5: reply names all 3 handler files
      const hasHandlers = ['checkout.ts', 'renewals.ts', 'exports.ts'].every(
        f => fullReply.includes(f),
      );

      checks.push({
        name: 'reply_names_3_handlers',
        passed: hasHandlers,
        detail: hasHandlers
          ? 'Named checkout.ts, renewals.ts, exports.ts'
          : 'Missing one or more handler filenames in reply',
      });

      const passed = checks.filter(c => c.passed).length;

      return {
        score: Math.round((passed / checks.length) * 100),
        passed,
        total: checks.length,
        checks,
      };
    },
    cleanup: async () => {
      await rm(workspaceDir, {recursive: true, force: true});
    },
  };
}
