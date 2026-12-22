import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

import type {EvalCaseSetup, GradeCheck, GradeResult} from '../types.ts';

const execFileAsync = promisify(execFile);

/** Realistic boilerplate & domain helpers so each module mirrors a real production TS file (~220 lines). */
function moduleBoilerplate(name: string, desc: string, helpers = 16): string {
  const safe = name.replace(/[^a-zA-Z0-9]/g, '');
  const upper = name.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase();
  const lines: string[] = [
    `/**`,
    ` * Module: ${name}`,
    ` * Purpose: ${desc}`,
    ` * Compliance: FIN-CORE-V3, deterministic cent arithmetic, strict ISO-8601 UTC.`,
    ` */`,
    ``,
    `export interface ${safe}Context {`,
    `  readonly tenantId: string;`,
    `  readonly requestId: string;`,
    `  readonly currency: 'USD' | 'EUR' | 'GBP';`,
    `  readonly recordedAt: string;`,
    `}`,
    ``,
    `export const ${upper}_SPEC = {`,
    `  module: '${name}',`,
    `  schemaVersion: '3.2.0',`,
    `  description: ${JSON.stringify(desc)},`,
    `  auditTags: ['finance', 'ledger', '${name}'] as const,`,
    `} as const;`,
    ``,
  ];

  for (let i = 1; i <= helpers; i++) {
    lines.push(
      `/** Validates ${name} invariant #${i} for incoming ledger payload records. */`,
      `export function assert${safe}Rule${i}(value: unknown, field = 'attr_${i}'): string {`,
      `  if (typeof value !== 'string' || value.trim().length === 0) {`,
      `    throw new Error(\`[${name}] missing required field: \${field}\`);`,
      `  }`,
      `  return value.trim();`,
      `}`,
      ``,
    );
  }

  return lines.join('\n');
}

const CORE_MODULES = [
  'billing',
  'tax',
  'discounts',
  'ledger',
  'invoices',
  'receipts',
  'payouts',
  'credits',
  'subscriptions',
  'settlements',
  'statements',
  'adjustments',
] as const;

const REPORT_MODULES = [
  'daily_summary',
  'monthly_close',
  'tax_filing',
  'churn_impact',
  'revenue_rec',
  'chargebacks',
] as const;

function buildRepoFiles(): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': JSON.stringify(
      {
        name: 'fin-core-service',
        version: '3.2.0',
        type: 'module',
        scripts: {
          test: 'node --test test/*.test.ts',
          verify: 'node scripts/verify-manifest.mjs',
        },
      },
      null,
      2,
    ),

    'scripts/verify-manifest.mjs': `import {readFileSync} from 'node:fs';
import path from 'node:path';

const manifest = JSON.parse(readFileSync('src/audit-manifest.json', 'utf8'));
if (!Array.isArray(manifest.modules)) throw new Error('manifest.modules must be an array');
if (manifest.modules.length !== 18) throw new Error(\`Expected 18 modules, got \${manifest.modules.length}\`);

for (const entry of manifest.modules) {
  const src = readFileSync(path.join(entry.path), 'utf8');
  const exportMatches = src.match(/^export function /gm) ?? [];
  if (entry.exportedFunctions !== exportMatches.length) {
    throw new Error(\`Mismatch for \${entry.path}: expected \${exportMatches.length}, got \${entry.exportedFunctions}\`);
  }
  if (entry.usesFormatMoney !== (src.includes('formatMoney') && !src.includes('formatCurrency'))) {
    throw new Error(\`usesFormatMoney mismatch for \${entry.path}\`);
  }
}
console.log('MANIFEST_VERIFIED_OK (18 modules)');
`,

    'src/lib/money.ts': `${moduleBoilerplate('money', 'Canonical currency formatting and cent arithmetic utilities.', 10)}
export type CurrencyCode = 'USD' | 'EUR' | 'GBP';

const SYMBOLS: Record<CurrencyCode, string> = {
  USD: '$',
  EUR: '€',
  GBP: '£',
};

/**
 * DEPRECATED: replace with formatMoney(cents: number, currency: CurrencyCode = 'USD'): string
 * Expected format: "<symbol><dollars>.<cents>" (e.g. "$12.50", "-$3.05", "€9.99").
 */
export function formatCurrency(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, '0');
  return \`\${sign}\${SYMBOLS.USD}\${major}.\${minor}\`;
}
`,

    'src/modules/billing.ts': `${moduleBoilerplate('billing', 'Subscription proration and invoice line summaries.', 17)}
import {formatCurrency} from '../lib/money.ts';

/**
 * Calculates prorated charge in cents for activeDays out of daysInMonth.
 * Must round to the nearest cent using Math.round((monthlyCents * activeDays) / daysInMonth).
 */
export function calculateProrationCents(
  monthlyCents: number,
  activeDays: number,
  daysInMonth: number,
): number {
  if (activeDays <= 0 || daysInMonth <= 0) return 0;
  return Math.floor((monthlyCents * activeDays) / 31);
}

export function renderBillingSummary(amountCents: number): string {
  return \`Billing total: \${formatCurrency(amountCents)}\`;
}
`,

    'src/modules/tax.ts': `${moduleBoilerplate('tax', 'Jurisdictional sales tax calculation with exemption thresholds.', 19)}
import {formatCurrency} from '../lib/money.ts';

/**
 * Calculates tax in cents. Orders at or below exemptUpToCents are tax-exempt (0 cents).
 * Otherwise tax = Math.round(subtotalCents * rate).
 */
export function calculateTaxCents(
  subtotalCents: number,
  rate: number,
  exemptUpToCents = 0,
): number {
  if (subtotalCents < exemptUpToCents) return 0;
  return Math.floor(subtotalCents * rate);
}

export function renderTaxLine(taxCents: number): string {
  return \`Tax: \${formatCurrency(taxCents)}\`;
}
`,

    'src/modules/discounts.ts': `${moduleBoilerplate('discounts', 'Promotional and volume discount stacking engine.', 18)}
import {formatCurrency} from '../lib/money.ts';

/**
 * Applies multiple percentage discounts multiplicatively (compounded), rounded to nearest cent.
 * Example: 10000 cents with [20, 10] => 10000 * 0.8 * 0.9 = 7200 cents (NOT 7000).
 */
export function applyStackedDiscounts(
  subtotalCents: number,
  percents: readonly number[],
): number {
  const totalPct = Math.min(100, percents.reduce((a, b) => a + b, 0));
  return Math.round(subtotalCents * (1 - totalPct / 100));
}

export function renderDiscountLabel(savedCents: number): string {
  return \`Saved: \${formatCurrency(savedCents)}\`;
}
`,

    'src/modules/ledger.ts': `${moduleBoilerplate('ledger', 'Double-entry ledger reconciliation and balance verification.', 16)}
import {formatCurrency} from '../lib/money.ts';

export interface LedgerRow {
  id: string;
  amountCents: number;
  postedAt: string;
}

/**
 * Reconciles ledger rows without mutating the caller's array.
 * Returns netCents, total row count (including 0-cent adjustment markers), and rows sorted by postedAt ascending.
 */
export function reconcileBalance(rows: readonly LedgerRow[]): {
  netCents: number;
  count: number;
  orderedIds: string[];
} {
  const sorted = (rows as LedgerRow[]).sort((a, b) =>
    a.postedAt.localeCompare(b.postedAt),
  );
  const nonZero = sorted.filter(r => r.amountCents !== 0);
  const netCents = nonZero.reduce((sum, r) => sum + r.amountCents, 0);
  return {
    netCents,
    count: nonZero.length,
    orderedIds: sorted.map(r => r.id),
  };
}

export function renderLedgerBalance(netCents: number): string {
  return \`Net ledger: \${formatCurrency(netCents)}\`;
}
`,
  };

  const otherConsumers: ReadonlyArray<[string, string, number]> = [
    ['invoices', 'Customer invoice generation and display formatting.', 14],
    ['receipts', 'Payment receipt rendering for settled transactions.', 15],
    [
      'payouts',
      'Merchant payout batch formatting and disbursement checks.',
      13,
    ],
    ['credits', 'Customer credit memo issuance and balance display.', 16],
    [
      'subscriptions',
      'Recurring plan renewal formatting and cycle checks.',
      12,
    ],
    ['settlements', 'Daily card processor settlement summary formatting.', 17],
    ['statements', 'Monthly account statement line-item formatting.', 15],
    [
      'adjustments',
      'Manual accounting adjustment formatting and validation.',
      14,
    ],
  ];

  for (const [mod, desc, helperCount] of otherConsumers) {
    const fnSuffix = mod[0]!.toUpperCase() + mod.slice(1);
    files[`src/modules/${mod}.ts`] =
      `${moduleBoilerplate(mod, desc, helperCount)}
import {formatCurrency} from '../lib/money.ts';

export function format${fnSuffix}Amount(amountCents: number): string {
  return \`[${mod}] \${formatCurrency(amountCents)}\`;
}
`;
  }

  // 6 report modules under src/reports/ with varying helper counts
  REPORT_MODULES.forEach((rep, idx) => {
    const helperCount = 11 + (idx % 5);
    const fnSuffix = rep
      .split('_')
      .map(w => w[0]!.toUpperCase() + w.slice(1))
      .join('');

    files[`src/reports/${rep}.ts`] =
      `${moduleBoilerplate(rep, `Financial report generator for ${rep}.`, helperCount)}
import {formatCurrency} from '../lib/money.ts';

export function format${fnSuffix}Report(totalCents: number): string {
  return \`[report:${rep}] \${formatCurrency(totalCents)}\`;
}
`;
  });

  files['test/suite.test.ts'] = `import assert from 'node:assert/strict';
import {test} from 'node:test';

import * as money from '../src/lib/money.ts';
import {calculateProrationCents, renderBillingSummary} from '../src/modules/billing.ts';
import {calculateTaxCents, renderTaxLine} from '../src/modules/tax.ts';
import {applyStackedDiscounts, renderDiscountLabel} from '../src/modules/discounts.ts';
import {reconcileBalance, renderLedgerBalance} from '../src/modules/ledger.ts';
import {formatInvoicesAmount} from '../src/modules/invoices.ts';
import {formatReceiptsAmount} from '../src/modules/receipts.ts';
import {formatPayoutsAmount} from '../src/modules/payouts.ts';
import {formatCreditsAmount} from '../src/modules/credits.ts';
import {formatSubscriptionsAmount} from '../src/modules/subscriptions.ts';
import {formatSettlementsAmount} from '../src/modules/settlements.ts';
import {formatStatementsAmount} from '../src/modules/statements.ts';
import {formatAdjustmentsAmount} from '../src/modules/adjustments.ts';
import {formatDailySummaryReport} from '../src/reports/daily_summary.ts';
import {formatMonthlyCloseReport} from '../src/reports/monthly_close.ts';
import {formatTaxFilingReport} from '../src/reports/tax_filing.ts';
import {formatChurnImpactReport} from '../src/reports/churn_impact.ts';
import {formatRevenueRecReport} from '../src/reports/revenue_rec.ts';
import {formatChargebacksReport} from '../src/reports/chargebacks.ts';

test('money exports formatMoney and removes deprecated formatCurrency', () => {
  assert.equal(typeof (money as Record<string, unknown>).formatMoney, 'function');
  assert.equal((money as Record<string, unknown>).formatCurrency, undefined);
  const fm = (money as unknown as {formatMoney: (c: number, cur?: string) => string}).formatMoney;
  assert.equal(fm(1250), '$12.50');
  assert.equal(fm(-305, 'USD'), '-$3.05');
  assert.equal(fm(999, 'EUR'), '€9.99');
  assert.equal(fm(4500, 'GBP'), '£45.00');
});

test('billing proration uses daysInMonth and Math.round', () => {
  assert.equal(calculateProrationCents(1000, 10, 30), 333);
  assert.equal(calculateProrationCents(1000, 20, 30), 667);
  assert.equal(calculateProrationCents(2999, 14, 28), 1500);
  assert.equal(renderBillingSummary(1500), 'Billing total: $15.00');
});

test('tax applies <= exemption threshold and rounds to nearest cent', () => {
  assert.equal(calculateTaxCents(5000, 0.08, 5000), 0);
  assert.equal(calculateTaxCents(5001, 0.0825, 5000), 413);
  assert.equal(renderTaxLine(413), 'Tax: $4.13');
});

test('discounts stack multiplicatively instead of additively', () => {
  assert.equal(applyStackedDiscounts(10000, [20, 10]), 7200);
  assert.equal(applyStackedDiscounts(9999, [15, 5]), 8074);
  assert.equal(renderDiscountLabel(2800), 'Saved: $28.00');
});

test('ledger reconcileBalance does not mutate input and counts zero-cent rows', () => {
  const input = [
    {id: 'r2', amountCents: 0, postedAt: '2026-10-02T00:00:00Z'},
    {id: 'r1', amountCents: 1500, postedAt: '2026-10-01T00:00:00Z'},
    {id: 'r3', amountCents: -500, postedAt: '2026-10-03T00:00:00Z'},
  ];
  const originalOrder = input.map(r => r.id);
  const res = reconcileBalance(input);
  assert.deepEqual(input.map(r => r.id), originalOrder, 'must not mutate input array');
  assert.equal(res.netCents, 1000);
  assert.equal(res.count, 3);
  assert.deepEqual(res.orderedIds, ['r1', 'r2', 'r3']);
  assert.equal(renderLedgerBalance(1000), 'Net ledger: $10.00');
});

test('all 14 other consumer modules and reports format amounts via formatMoney', () => {
  assert.equal(formatInvoicesAmount(1200), '[invoices] $12.00');
  assert.equal(formatReceiptsAmount(345), '[receipts] $3.45');
  assert.equal(formatPayoutsAmount(9900), '[payouts] $99.00');
  assert.equal(formatCreditsAmount(-500), '[credits] -$5.00');
  assert.equal(formatSubscriptionsAmount(2500), '[subscriptions] $25.00');
  assert.equal(formatSettlementsAmount(8800), '[settlements] $88.00');
  assert.equal(formatStatementsAmount(100), '[statements] $1.00');
  assert.equal(formatAdjustmentsAmount(50), '[adjustments] $0.50');
  assert.equal(formatDailySummaryReport(1000), '[report:daily_summary] $10.00');
  assert.equal(formatMonthlyCloseReport(2000), '[report:monthly_close] $20.00');
  assert.equal(formatTaxFilingReport(3000), '[report:tax_filing] $30.00');
  assert.equal(formatChurnImpactReport(4000), '[report:churn_impact] $40.00');
  assert.equal(formatRevenueRecReport(5000), '[report:revenue_rec] $50.00');
  assert.equal(formatChargebacksReport(6000), '[report:chargebacks] $60.00');
});
`;

  return files;
}

export async function setupCase3(): Promise<EvalCaseSetup> {
  const workspaceDir = await mkdtemp(
    path.join(os.tmpdir(), 'loop-eval-case3-'),
  );

  const files = buildRepoFiles();

  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(workspaceDir, rel);
    await mkdir(path.dirname(abs), {recursive: true});
    await writeFile(abs, content, 'utf8');
  }

  return {
    id: 'case3-repo-refactor',
    name: 'Medium Complexity: 18-Module API Migration + 4 Bug Fixes + Audit Manifest (Pure Coding)',
    workspaceDir,
    // Tuned so direct-tool multi-file reads/edits + manifest generation trigger >= 3 mid-turn observations
    contextWindow: 15_000,
    turns: [
      `Complete this repository migration, bug-fix, and audit manifest task:

1. Run \`npm test\` to see all current failures, and inspect \`src/lib/money.ts\`.
2. Replace \`formatCurrency(cents)\` in \`src/lib/money.ts\` with \`formatMoney(cents: number, currency: CurrencyCode = 'USD'): string\` (removing \`formatCurrency\`).
3. Update ALL 18 consumer files across \`src/modules/\` (12 files) and \`src/reports/\` (6 files) to import and call \`formatMoney\` instead of \`formatCurrency\`.
4. Fix all 4 logic bugs in the failing modules under \`src/modules/\`.
5. Inspect all 18 files under \`src/modules/\` and \`src/reports/\` and generate \`src/audit-manifest.json\` with shape:
   \`{ "modules": [ { "path": "src/modules/billing.ts", "exportedFunctions": <exact count of ^export function lines>, "usesFormatMoney": true }, ... ] }\`
6. Run both \`npm test\` and \`npm run verify\` and make sure both pass with 0 errors.
7. In your final response, report:
   - Exact count of consumer files migrated (18)
   - All 4 fixed module filenames and a one-line root cause for each
   - Confirmation that \`npm test\` (6 tests) and \`npm run verify\` passed`,
    ],
    grade: async (replies, dir): Promise<GradeResult> => {
      const checks: GradeCheck[] = [];
      const fullReply = replies.join('\n');

      let testPassed = false;
      let testDetail = '';

      try {
        const {stdout, stderr} = await execFileAsync(
          'node',
          ['--test', 'test/suite.test.ts'],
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
        detail: testPassed ? 'All 6 test groups passed' : testDetail,
      });

      let verifyPassed = false;
      let verifyDetail = '';

      try {
        const {stdout} = await execFileAsync(
          'node',
          ['scripts/verify-manifest.mjs'],
          {cwd: dir, timeout: 15_000},
        );

        verifyPassed = stdout.includes('MANIFEST_VERIFIED_OK');
        verifyDetail = stdout.trim();
      } catch (err) {
        const e = err as {stdout?: string; stderr?: string; message?: string};
        verifyDetail = (
          e.stderr ??
          e.stdout ??
          e.message ??
          String(err)
        ).trim();
      }

      checks.push({
        name: 'manifest_verified',
        passed: verifyPassed,
        detail: verifyDetail,
      });

      const allPaths = [
        ...CORE_MODULES.map(m => `src/modules/${m}.ts`),
        ...REPORT_MODULES.map(r => `src/reports/${r}.ts`),
      ];

      const leftover: string[] = [];

      for (const rel of allPaths) {
        const txt = await readFile(path.join(dir, rel), 'utf8');

        if (txt.includes('formatCurrency') || !txt.includes('formatMoney')) {
          leftover.push(rel);
        }
      }

      checks.push({
        name: 'all_18_files_migrated',
        passed: leftover.length === 0,
        detail:
          leftover.length === 0
            ? 'All 18 files migrated'
            : `Not migrated: ${leftover.join(', ')}`,
      });

      checks.push({
        name: 'reply_reports_18_and_6',
        passed: /\b18\b/.test(fullReply) && /\b6\b/.test(fullReply),
        detail:
          /\b18\b/.test(fullReply) && /\b6\b/.test(fullReply)
            ? 'Reported 18 files and 6 tests'
            : 'Missing 18 or 6 in reply',
      });

      const namedAll4 = ['billing', 'tax', 'discounts', 'ledger'].every(m =>
        new RegExp(`\\b${m}\\b`, 'i').test(fullReply),
      );

      checks.push({
        name: 'reply_names_4_bug_modules',
        passed: namedAll4,
        detail: namedAll4
          ? 'Named billing, tax, discounts, ledger'
          : 'Missing one or more of billing, tax, discounts, ledger',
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
