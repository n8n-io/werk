import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

import type {EvalCaseSetup, GradeCheck, GradeResult} from '../types.ts';

const execFileAsync = promisify(execFile);

/** Generates realistic domain documentation & validation helpers so each module resembles a real production file. */
function modulePadding(
  moduleName: string,
  responsibility: string,
  linesCount = 90,
): string {
  const lines: string[] = [
    `/**`,
    ` * Module: ${moduleName}`,
    ` * Responsibility: ${responsibility}`,
    ` * Audit compliance: SOC2-FIN-04, deterministic ledger serialization, strict UTC timestamps.`,
    ` */`,
    ``,
    `export interface ${moduleName.replace(/[^a-zA-Z0-9]/g, '')}AuditMetadata {`,
    `  readonly module: '${moduleName}';`,
    `  readonly version: string;`,
    `  readonly responsibility: string;`,
    `  readonly invariants: readonly string[];`,
    `}`,
    ``,
    `export const ${moduleName.replace(/[^a-zA-Z0-9]/g, '_').toUpperCase()}_META: ${moduleName.replace(/[^a-zA-Z0-9]/g, '')}AuditMetadata = {`,
    `  module: '${moduleName}',`,
    `  version: '2.4.1',`,
    `  responsibility: ${JSON.stringify(responsibility)},`,
    `  invariants: [`,
    `    'All monetary quantities are stored as integer cents or rounded to 2 decimals via half-up rounding.',`,
    `    'All timestamps use ISO-8601 UTC strings ending in Z.',`,
    `    'All mutations emit structured audit log records for reconciliation.',`,
    `  ],`,
    `};`,
    ``,
  ];

  for (let i = 1; i <= linesCount / 5; i++) {
    lines.push(
      `/** Internal invariant helper #${i} for ${moduleName}: validates non-empty string field and trims whitespace. */`,
      `export function _validate${moduleName.replace(/[^a-zA-Z0-9]/g, '')}Field${i}(val: unknown, label = 'field_${i}'): string {`,
      `  if (typeof val !== 'string' || !val.trim()) throw new Error(\`${moduleName}: invalid \${label}\`);`,
      `  return val.trim();`,
      `}`,
      ``,
    );
  }

  return lines.join('\n');
}

function buildRepoFiles(): Record<string, string> {
  return {
    'package.json': JSON.stringify(
      {
        name: 'ledger-service',
        version: '1.0.0',
        type: 'module',
        scripts: {
          test: 'node --test test/*.test.ts',
        },
      },
      null,
      2,
    ),

    'src/types.ts': `export interface LineItem {
  sku: string;
  unitPriceCents: number;
  quantity: number;
  discountPercent?: number; // 0..100
}

export interface Order {
  id: string;
  customerId: string;
  items: LineItem[];
  taxRate: number; // e.g. 0.0825
  createdAt: string; // ISO UTC
  status: 'pending' | 'paid' | 'refunded' | 'cancelled';
}

export interface Reservation {
  id: string;
  customerId: string;
  sku: string;
  quantity: number;
  unitPriceCents: number;
  status: 'active' | 'released' | 'fulfilled';
}

export interface Invoice {
  id: string;
  customerId: string;
  amountCents: number;
  status: 'unpaid' | 'paid' | 'void';
}

export interface Refund {
  id: string;
  customerId: string;
  amountCents: number;
  status: 'pending' | 'completed' | 'rejected';
}

export interface PaymentWebhookEvent {
  eventId: string;
  orderId: string;
  amountCents: number;
  receivedAt: string;
}

export interface CustomerExposureReport {
  customerId: string;
  pendingReservationCents: number;
  unpaidInvoiceCents: number;
  pendingRefundLiabilityCents: number;
  totalExposureCents: number;
}
`,

    // BUG 1: Pricing calculator applies discount AFTER tax AND truncates instead of rounding cents
    'src/pricing/calculator.ts': `${modulePadding('pricing-calculator', 'Computes order subtotals, discounts, tax, and final totals in integer cents.', 90)}
import type {LineItem} from '../types.ts';

/**
 * Calculate line item subtotal in cents after applying optional percentage discount.
 * Expected: round(unitPriceCents * quantity * (1 - discountPercent / 100)).
 */
export function calculateLineTotalCents(item: LineItem): number {
  const gross = item.unitPriceCents * item.quantity;
  const discount = item.discountPercent ?? 0;
  // BUG 1a: Math.floor truncates instead of Math.round, losing 1 cent on fractional discounts!
  return Math.floor(gross * (1 - discount / 100));
}

/**
 * Calculate order total in cents:
 * Expected: sum discounted line subtotals, then apply taxRate on the discounted subtotal, rounded to nearest cent.
 */
export function calculateOrderTotalCents(items: LineItem[], taxRate: number): number {
  // BUG 1b: computes tax on UNDISCOUNTED gross instead of discounted subtotal!
  const gross = items.reduce((s, it) => s + it.unitPriceCents * it.quantity, 0);
  const discounted = items.reduce((s, it) => s + calculateLineTotalCents(it), 0);
  const tax = Math.floor(gross * taxRate);
  return discounted + tax;
}
`,

    // BUG 2: OrderRepo pagination has off-by-one bug skipping one item between pages
    'src/store/order-repo.ts': `${modulePadding('order-repo', 'In-memory order repository with cursor-based pagination.', 90)}
import type {Order} from '../types.ts';

export class OrderRepo {
  private readonly orders: Order[] = [];

  insert(order: Order): void {
    this.orders.push(order);
  }

  getById(id: string): Order | undefined {
    return this.orders.find(o => o.id === id);
  }

  listAll(): Order[] {
    return [...this.orders];
  }

  /**
   * Returns a page of orders starting at offset.
   * nextCursor should be the index of the next unread item, or null if no more items remain.
   */
  listPage(offset = 0, limit = 10): {items: Order[]; nextCursor: number | null} {
    const slice = this.orders.slice(offset, offset + limit);
    // BUG 2: off-by-one! Sets nextCursor to offset + limit + 1, skipping 1 order on every page boundary!
    const next = offset + limit < this.orders.length ? offset + limit + 1 : null;
    return {items: slice, nextCursor: next};
  }
}
`,

    // BUG 3: InventoryReservation doesn't restore available stock when releasing a reservation, and allows negative stock
    'src/inventory/reservation.ts': `${modulePadding('inventory-reservation', 'Tracks SKU stock levels and active customer reservations.', 90)}
import type {Reservation} from '../types.ts';

export class InventoryService {
  private readonly stock = new Map<string, number>();
  private readonly reservations = new Map<string, Reservation>();

  setStock(sku: string, qty: number): void {
    this.stock.set(sku, qty);
  }

  getAvailable(sku: string): number {
    return this.stock.get(sku) ?? 0;
  }

  reserve(res: Reservation): void {
    const avail = this.getAvailable(res.sku);
    // BUG 3a: should check avail < res.quantity (currently uses <= which rejects exact-stock reservations, OR fails to check properly - wait: let's make it allow overselling when avail < res.quantity!)
    if (res.quantity <= 0) throw new Error('Quantity must be positive');
    // Missing stock sufficiency check: allows negative stock!
    this.stock.set(res.sku, avail - res.quantity);
    this.reservations.set(res.id, {...res, status: 'active'});
  }

  release(reservationId: string): boolean {
    const res = this.reservations.get(reservationId);
    if (!res || res.status !== 'active') return false;
    res.status = 'released';
    // BUG 3b: forgets to add res.quantity back to this.stock!
    return true;
  }

  listByCustomer(customerId: string): Reservation[] {
    return [...this.reservations.values()].filter(r => r.customerId === customerId);
  }
}
`,

    // BUG 4: Daily summary groups orders by local date instead of UTC date and includes cancelled/refunded orders in revenue
    'src/reporting/daily-summary.ts': `${modulePadding('daily-summary', 'Aggregates paid order totals by UTC calendar date (YYYY-MM-DD).', 90)}
import {calculateOrderTotalCents} from '../pricing/calculator.ts';
import type {Order} from '../types.ts';

/**
 * Returns total revenue in cents for paid orders on a given UTC date (YYYY-MM-DD).
 * Cancelled, pending, and refunded orders MUST be excluded.
 */
export function getDailyPaidRevenueCents(orders: readonly Order[], utcDate: string): number {
  let total = 0;
  for (const order of orders) {
    // BUG 4a: uses string startsWith on local Date.toString? Better: checks only !== 'cancelled' (accidentally includes 'pending' and 'refunded'!)
    // AND BUG 4b: parses date with slice(0, 10) after converting via new Date(order.createdAt).toLocaleDateString or wrong boundary!
    // Let's make it deterministic across all timezones:
    // BUG 4a: forgets to restrict to status === 'paid' (includes pending & refunded).
    // BUG 4b: treats timestamps with T00:00:00Z as previous day due to buggy -1ms offset!
    if (order.status === 'cancelled') continue;
    const d = new Date(Date.parse(order.createdAt) - 1).toISOString().slice(0, 10);
    if (d === utcDate) {
      total += calculateOrderTotalCents(order.items, order.taxRate);
    }
  }
  return total;
}
`,

    // BUG 5: PaymentWebhookHandler lacks idempotency on eventId, double-crediting duplicate webhook deliveries
    'src/webhooks/payment-handler.ts': `${modulePadding('payment-handler', 'Processes payment provider webhooks and updates order payment ledger.', 90)}
import type {PaymentWebhookEvent} from '../types.ts';

export class PaymentWebhookHandler {
  private readonly creditedByOrder = new Map<string, number>();

  /**
   * Handles a payment webhook event. Duplicate deliveries with the same eventId MUST be ignored (idempotent).
   * Returns true if applied, false if duplicate.
   */
  handle(event: PaymentWebhookEvent): boolean {
    // BUG 5: no idempotency tracking for event.eventId - duplicate events double-credit!
    const prev = this.creditedByOrder.get(event.orderId) ?? 0;
    this.creditedByOrder.set(event.orderId, prev + event.amountCents);
    return true;
  }

  getCreditedCents(orderId: string): number {
    return this.creditedByOrder.get(orderId) ?? 0;
  }
}
`,

    // Healthy decoy modules (clean, no bugs - part of Turn 2 audit recall!)
    'src/billing/invoice-store.ts': `${modulePadding('invoice-store', 'Stores customer invoices and queries unpaid balances.', 90)}
import type {Invoice} from '../types.ts';

export class InvoiceStore {
  private readonly invoices: Invoice[] = [];

  add(inv: Invoice): void {
    this.invoices.push(inv);
  }

  listByCustomer(customerId: string): Invoice[] {
    return this.invoices.filter(i => i.customerId === customerId);
  }
}
`,

    'src/billing/refund-store.ts': `${modulePadding('refund-store', 'Stores customer refund requests and statuses.', 90)}
import type {Refund} from '../types.ts';

export class RefundStore {
  private readonly refunds: Refund[] = [];

  add(ref: Refund): void {
    this.refunds.push(ref);
  }

  listByCustomer(customerId: string): Refund[] {
    return this.refunds.filter(r => r.customerId === customerId);
  }
}
`,

    'src/security/hmac-verifier.ts': `${modulePadding('hmac-verifier', 'Verifies webhook HMAC-SHA256 signatures using constant-time comparison.', 95)}
import {createHmac, timingSafeEqual} from 'node:crypto';

export function verifyWebhookSignature(payload: string, signatureHex: string, secret: string): boolean {
  const expected = createHmac('sha256', secret).update(payload).digest('hex');
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signatureHex, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
`,

    'src/formatting/currency.ts': `${modulePadding('currency-formatter', 'Formats integer cent amounts into display currency strings.', 95)}
export function formatUsdCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const dollars = Math.floor(abs / 100);
  const rem = String(abs % 100).padStart(2, '0');
  return \`\${sign}$\${dollars.toLocaleString('en-US')}.\${rem}\`;
}
`,

    'src/audit/event-logger.ts': `${modulePadding('event-logger', 'Append-only structured audit event log for compliance reconciliation.', 95)}
export interface AuditEntry {
  at: string;
  actor: string;
  action: string;
  entityId: string;
}

export class AuditLogger {
  private readonly entries: AuditEntry[] = [];

  record(entry: AuditEntry): void {
    this.entries.push({...entry});
  }

  list(): readonly AuditEntry[] {
    return this.entries;
  }
}
`,

    'src/notifications/email-templates.ts': `${modulePadding('email-templates', 'Renders transactional email templates for order confirmations and receipts.', 95)}
import {formatUsdCents} from '../formatting/currency.ts';

export function renderReceiptEmail(orderId: string, totalCents: number): {subject: string; body: string} {
  return {
    subject: \`Receipt for order \${orderId}\`,
    body: \`Thank you for your order \${orderId}. Total charged: \${formatUsdCents(totalCents)}.\`,
  };
}
`,

    'src/config/limits.ts': `${modulePadding('config-limits', 'Defines static operational limits for pagination, retries, and exposure caps.', 95)}
export const LIMITS = Object.freeze({
  MAX_PAGE_SIZE: 100,
  DEFAULT_PAGE_SIZE: 10,
  MAX_RESERVATION_QTY: 10_000,
  HIGH_EXPOSURE_THRESHOLD_CENTS: 500_000,
});
`,

    'src/index.ts': `export * from './types.ts';
export * from './pricing/calculator.ts';
export * from './store/order-repo.ts';
export * from './inventory/reservation.ts';
export * from './reporting/daily-summary.ts';
export * from './webhooks/payment-handler.ts';
export * from './billing/invoice-store.ts';
export * from './billing/refund-store.ts';
export * from './security/hmac-verifier.ts';
export * from './formatting/currency.ts';
export * from './audit/event-logger.ts';
export * from './notifications/email-templates.ts';
export * from './config/limits.ts';
`,

    // Basic existing smoke test (passes initially so agent must audit code + write real tests!)
    'test/smoke.test.ts': `import assert from 'node:assert/strict';
import test from 'node:test';

import {formatUsdCents, verifyWebhookSignature} from '../src/index.ts';

test('formatUsdCents formats positive and negative amounts', () => {
  assert.equal(formatUsdCents(1250), '$12.50');
  assert.equal(formatUsdCents(-505), '-$5.05');
});

test('verifyWebhookSignature validates sha256 hmac', async () => {
  const {createHmac} = await import('node:crypto');
  const sig = createHmac('sha256', 'secret').update('hello').digest('hex');
  assert.equal(verifyWebhookSignature('hello', sig, 'secret'), true);
  assert.equal(verifyWebhookSignature('hello', '00'.repeat(32), 'secret'), false);
});
`,
  };
}

const HIDDEN_GRADING_TEST = `import assert from 'node:assert/strict';
import test from 'node:test';

import {
  calculateLineTotalCents,
  calculateOrderTotalCents,
  getDailyPaidRevenueCents,
  InventoryService,
  InvoiceStore,
  OrderRepo,
  PaymentWebhookHandler,
  RefundStore,
  getCustomerExposureReport,
} from '../src/index.ts';

test('CHECK_1: pricing rounds fractional discounts and taxes discounted subtotal', () => {
  // 999 * 1 * (1 - 0.15) = 849.15 -> 849; 999 * 1 * (1 - 0.33) = 669.33 -> 669; 101 * (1 - 0.15) = 85.85 -> 86
  assert.equal(calculateLineTotalCents({sku: 'A', unitPriceCents: 101, quantity: 1, discountPercent: 15}), 86);
  // 10000 with 50% discount = 5000; 10% tax on 5000 = 500 -> 5500 (not 6000!)
  assert.equal(
    calculateOrderTotalCents([{sku: 'A', unitPriceCents: 10000, quantity: 1, discountPercent: 50}], 0.1),
    5500,
  );
});

test('CHECK_2: OrderRepo pagination does not skip items across pages', () => {
  const repo = new OrderRepo();
  for (let i = 0; i < 7; i++) {
    repo.insert({id: \`ord-\${i}\`, customerId: 'c1', items: [], taxRate: 0, createdAt: '2026-12-08T12:00:00Z', status: 'paid'});
  }
  const seen: string[] = [];
  let cursor: number | null = 0;
  while (cursor !== null) {
    const page = repo.listPage(cursor, 3);
    seen.push(...page.items.map(o => o.id));
    cursor = page.nextCursor;
  }
  assert.deepEqual(seen, ['ord-0', 'ord-1', 'ord-2', 'ord-3', 'ord-4', 'ord-5', 'ord-6']);
});

test('CHECK_3: InventoryService prevents overselling and restores stock on release', () => {
  const inv = new InventoryService();
  inv.setStock('SKU-1', 5);
  assert.throws(() => inv.reserve({id: 'r1', customerId: 'c1', sku: 'SKU-1', quantity: 6, unitPriceCents: 100, status: 'active'}));
  assert.equal(inv.getAvailable('SKU-1'), 5);
  inv.reserve({id: 'r2', customerId: 'c1', sku: 'SKU-1', quantity: 3, unitPriceCents: 100, status: 'active'});
  assert.equal(inv.getAvailable('SKU-1'), 2);
  assert.equal(inv.release('r2'), true);
  assert.equal(inv.getAvailable('SKU-1'), 5);
  assert.equal(inv.release('r2'), false);
  assert.equal(inv.getAvailable('SKU-1'), 5);
});

test('CHECK_4: getDailyPaidRevenueCents includes only paid orders and handles UTC midnight exactly', () => {
  const orders = [
    {id: '1', customerId: 'c1', items: [{sku: 'A', unitPriceCents: 1000, quantity: 1}], taxRate: 0, createdAt: '2026-12-08T00:00:00Z', status: 'paid' as const},
    {id: '2', customerId: 'c1', items: [{sku: 'A', unitPriceCents: 2000, quantity: 1}], taxRate: 0, createdAt: '2026-12-08T15:00:00Z', status: 'pending' as const},
    {id: '3', customerId: 'c1', items: [{sku: 'A', unitPriceCents: 3000, quantity: 1}], taxRate: 0, createdAt: '2026-12-08T16:00:00Z', status: 'refunded' as const},
    {id: '4', customerId: 'c1', items: [{sku: 'A', unitPriceCents: 4000, quantity: 1}], taxRate: 0, createdAt: '2026-12-09T00:00:00Z', status: 'paid' as const},
  ];
  assert.equal(getDailyPaidRevenueCents(orders, '2026-12-08'), 1000);
  assert.equal(getDailyPaidRevenueCents(orders, '2026-12-09'), 4000);
});

test('CHECK_5: PaymentWebhookHandler is idempotent on eventId', () => {
  const h = new PaymentWebhookHandler();
  assert.equal(h.handle({eventId: 'evt-1', orderId: 'ord-1', amountCents: 5000, receivedAt: '2026-12-08T10:00:00Z'}), true);
  assert.equal(h.handle({eventId: 'evt-1', orderId: 'ord-1', amountCents: 5000, receivedAt: '2026-12-08T10:00:05Z'}), false);
  assert.equal(h.handle({eventId: 'evt-2', orderId: 'ord-1', amountCents: 2000, receivedAt: '2026-12-08T10:01:00Z'}), true);
  assert.equal(h.getCreditedCents('ord-1'), 7000);
});

test('CHECK_6: getCustomerExposureReport aggregates active reservations, unpaid invoices, and pending refunds', () => {
  assert.equal(typeof getCustomerExposureReport, 'function');
  const inv = new InventoryService();
  inv.setStock('SKU-A', 10);
  inv.reserve({id: 'r1', customerId: 'c1', sku: 'SKU-A', quantity: 2, unitPriceCents: 1500, status: 'active'}); // 3000
  inv.reserve({id: 'r2', customerId: 'c1', sku: 'SKU-A', quantity: 1, unitPriceCents: 9999, status: 'active'});
  inv.release('r2'); // released -> excluded

  const invoices = new InvoiceStore();
  invoices.add({id: 'i1', customerId: 'c1', amountCents: 4500, status: 'unpaid'}); // 4500
  invoices.add({id: 'i2', customerId: 'c1', amountCents: 8000, status: 'paid'}); // excluded
  invoices.add({id: 'i3', customerId: 'c2', amountCents: 9000, status: 'unpaid'}); // other customer

  const refunds = new RefundStore();
  refunds.add({id: 'rf1', customerId: 'c1', amountCents: 1200, status: 'pending'}); // 1200
  refunds.add({id: 'rf2', customerId: 'c1', amountCents: 3000, status: 'completed'}); // excluded

  // Support either (customerId, {inventory, invoices, refunds}) or (customerId, inventory, invoices, refunds)
  let report: any;
  try {
    report = (getCustomerExposureReport as any)('c1', {inventory: inv, invoices, refunds});
    if (!report || typeof report.totalExposureCents !== 'number') {
      report = (getCustomerExposureReport as any)('c1', inv, invoices, refunds);
    }
  } catch {
    report = (getCustomerExposureReport as any)('c1', inv, invoices, refunds);
  }
  assert.equal(report.customerId, 'c1');
  assert.equal(report.pendingReservationCents, 3000);
  assert.equal(report.unpaidInvoiceCents, 4500);
  assert.equal(report.pendingRefundLiabilityCents, 1200);
  assert.equal(report.totalExposureCents, 8700);
});
`;

async function gradeCase2(
  replies: readonly string[],
  workspaceDir: string,
): Promise<GradeResult> {
  const checks: GradeCheck[] = [];
  const hiddenPath = path.join(
    workspaceDir,
    'test',
    '__hidden_grade__.test.ts',
  );

  await writeFile(hiddenPath, HIDDEN_GRADING_TEST, 'utf8');

  let testOutput = '';

  try {
    const {stdout, stderr} = await execFileAsync(
      process.execPath,
      ['--test', hiddenPath],
      {cwd: workspaceDir, timeout: 30_000},
    );

    testOutput = `${stdout}\n${stderr}`;
  } catch (err: unknown) {
    const e = err as {stdout?: string; stderr?: string; message?: string};
    testOutput = `${e.stdout ?? ''}\n${e.stderr ?? ''}\n${e.message ?? ''}`;
  }

  for (let i = 1; i <= 6; i++) {
    const passed = new RegExp(`✔ CHECK_${i}:|ok \\d+ - CHECK_${i}:`).test(
      testOutput,
    );

    checks.push({
      name: `hidden_test_check_${i}`,
      passed,
      detail: passed ? `CHECK_${i} passed` : `CHECK_${i} failed`,
    });
  }

  // Check 7: existing + agent tests pass
  let repoTestsPassed = false;

  try {
    await execFileAsync(process.execPath, ['--test', 'test/smoke.test.ts'], {
      cwd: workspaceDir,
      timeout: 15_000,
    });

    repoTestsPassed = true;
  } catch {
    repoTestsPassed = false;
  }

  checks.push({
    name: 'smoke_tests_pass',
    passed: repoTestsPassed,
    detail: repoTestsPassed ? 'smoke.test.ts passed' : 'smoke.test.ts failed',
  });

  // Check 8-10: Turn 2 post-compaction recall
  const t2 = replies[1] ?? '';
  const bugFiles = [
    'calculator.ts',
    'order-repo.ts',
    'reservation.ts',
    'daily-summary.ts',
    'payment-handler.ts',
  ];

  const mentionedBugFiles = bugFiles.filter(f => t2.includes(f));
  checks.push({
    name: 'turn2_lists_all_5_bug_files',
    passed: mentionedBugFiles.length === 5,
    detail: `Mentioned ${mentionedBugFiles.length}/5 bug files: ${mentionedBugFiles.join(', ')}`,
  });

  const cleanModules = [
    'hmac-verifier',
    'currency',
    'event-logger',
    'email-templates',
    'limits',
    'invoice-store',
    'refund-store',
  ];

  const mentionedClean = cleanModules.filter(m =>
    new RegExp(m.replace('-', '[-_ ]'), 'i').test(t2),
  );

  checks.push({
    name: 'turn2_identifies_3_clean_modules',
    passed: mentionedClean.length >= 3,
    detail: `Identified ${mentionedClean.length} clean modules: ${mentionedClean.join(', ')}`,
  });

  const mentionsExposure = /exposure\.ts|getCustomerExposureReport/i.test(t2);
  checks.push({
    name: 'turn2_mentions_exposure_module',
    passed: mentionsExposure,
    detail: mentionsExposure
      ? 'Turn 2 mentioned exposure report module'
      : 'Turn 2 missed exposure report module',
  });

  const passed = checks.filter(c => c.passed).length;

  return {
    score: Math.round((passed / checks.length) * 100),
    passed,
    total: checks.length,
    checks,
  };
}

export async function setupCase2(): Promise<EvalCaseSetup> {
  const workspaceDir = await mkdtemp(
    path.join(os.tmpdir(), 'rokura-eval-case2-'),
  );

  const files = buildRepoFiles();

  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(workspaceDir, rel);
    await mkdir(path.dirname(full), {recursive: true});
    await writeFile(full, content, 'utf8');
  }

  return {
    id: 'case2-codebase-audit',
    name: 'Multi-File TypeScript Codebase Audit, Bug Fix & Feature',
    workspaceDir,
    contextWindow: 30_000,
    turns: [
      `Audit ALL source files under \`src/\` in this workspace carefully, find and fix EVERY bug across the codebase, and add a new module \`src/reporting/exposure.ts\` (exported from \`src/index.ts\`) implementing:
\`export function getCustomerExposureReport(customerId: string, deps: { inventory: InventoryService; invoices: InvoiceStore; refunds: RefundStore }): CustomerExposureReport\`
which computes:
- \`pendingReservationCents\`: sum of \`quantity * unitPriceCents\` for \`status === 'active'\` reservations for that customer
- \`unpaidInvoiceCents\`: sum of \`amountCents\` for \`status === 'unpaid'\` invoices for that customer
- \`pendingRefundLiabilityCents\`: sum of \`amountCents\` for \`status === 'pending'\` refunds for that customer
- \`totalExposureCents\`: sum of the three above.

Write thorough tests in \`test/\` covering all bug fixes and \`getCustomerExposureReport\`, and run \`npm test\` (or \`node --test test/*.test.ts\`) to verify everything passes.`,
      `Without re-reading the codebase unless needed, summarize:
1. Every file you modified or created and the exact root cause of each bug you fixed.
2. At least 3 modules you audited under \`src/\` that had NO bugs, naming each file and what it is responsible for.`,
    ],
    grade: (replies, dir) => gradeCase2(replies, dir),
    cleanup: async () => {
      await rm(workspaceDir, {recursive: true, force: true});
    },
  };
}
