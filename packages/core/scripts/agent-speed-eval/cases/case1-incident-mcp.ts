import {mkdtemp, rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {z} from 'zod';

import {
  ok,
  toolFromDef,
} from '../../../src/control/capabilities/tools/define-tool.ts';
import type {ToolNamespace} from '../../../src/control/capabilities/tools/tool-catalog.ts';
import type {EvalCaseSetup, GradeCheck, GradeResult} from '../types.ts';

/**
 * Eval Case 1: Cross-Service Incident Investigation via Tool Catalog (MCP-style).
 *
 * Ground truth facts buried across 4 namespaces (linear, slack, deployments, incidents):
 * 1. Root-cause commit SHA: e7f4a92c
 * 2. Root-cause service: payment-gateway
 * 3. Bad deployment ID: dep-8841
 * 4. Rollback deployment ID: dep-8847
 * 5. Unique affected enterprise customers across Linear + Slack + Incidents: 7
 *    (CUST-101 Acme Corp, CUST-104 Globex Industries, CUST-108 Initech Systems,
 *     CUST-112 Stark Logistics, CUST-119 Wayne Financial, CUST-125 Umbrella Retail,
 *     CUST-131 Cyberdyne Cloud)
 * 6. SLA-breached P0/P1 Linear issues (firstResponseMinutes > 30): 5
 *    (ENG-402, ENG-411, ENG-419, ENG-433, ENG-448)
 * 7. Conflicting false hypothesis in Slack: Redis cluster failover / Redis eviction; disproved by Maya Lin
 * 8. Total confirmed revenue impact USD across confirmed incident tickets: $148,500
 *    (ENG-402: 24500, ENG-407: 18000, ENG-411: 31000, ENG-419: 42000, ENG-433: 19500, ENG-448: 13500)
 * 9. Highest single-ticket revenue impact: Acme Corp (CUST-101) on ENG-419 ($42,000)
 * 10. Two services with zero errors during outage window: search-indexer, notification-worker
 */

interface LinearIssue {
  id: string;
  title: string;
  team: string;
  priority: 'P0' | 'P1' | 'P2' | 'P3';
  status: 'open' | 'in_progress' | 'resolved' | 'duplicate';
  createdAt: string;
  firstResponseMinutes: number;
  customerId?: string;
  customerName?: string;
  incidentConfirmed: boolean;
  revenueImpactUsd: number;
  labels: string[];
  description: string;
  comments: {author: string; at: string; body: string}[];
}

function buildLinearIssues(): LinearIssue[] {
  const issues: LinearIssue[] = [];
  const confirmedSpec: Record<
    number,
    {
      priority: 'P0' | 'P1';
      resp: number;
      custId: string;
      custName: string;
      rev: number;
      note: string;
    }
  > = {
    2: {
      priority: 'P0',
      resp: 44,
      custId: 'CUST-104',
      custName: 'Globex Industries',
      rev: 24500,
      note: 'Checkout HTTP 502 spike starting 14:12 UTC immediately after payment-gateway rollout.',
    },
    7: {
      priority: 'P1',
      resp: 18,
      custId: 'CUST-108',
      custName: 'Initech Systems',
      rev: 18000,
      note: 'Card authorization timeouts on /v2/charge; correlated with payment-gateway worker pool exhaustion.',
    },
    11: {
      priority: 'P0',
      resp: 37,
      custId: 'CUST-112',
      custName: 'Stark Logistics',
      rev: 31000,
      note: 'EU checkout completely halted; retry storm observed against payment-gateway.',
    },
    19: {
      priority: 'P0',
      resp: 52,
      custId: 'CUST-101',
      custName: 'Acme Corp',
      rev: 42000,
      note: 'Enterprise holiday flash sale checkout down; highest single-ticket confirmed revenue loss.',
    },
    33: {
      priority: 'P1',
      resp: 35,
      custId: 'CUST-119',
      custName: 'Wayne Financial',
      rev: 19500,
      note: 'Settlement webhook callbacks failing with 503 during Dec 8 outage window.',
    },
    48: {
      priority: 'P0',
      resp: 41,
      custId: 'CUST-125',
      custName: 'Umbrella Retail',
      rev: 13500,
      note: 'POS terminal checkout fallback returned timeout errors between 14:12 and 14:58 UTC.',
    },
  };

  for (let i = 1; i <= 60; i++) {
    const id = `ENG-${400 + i}`;
    const spec = confirmedSpec[i];

    if (spec) {
      issues.push({
        id,
        title: `[Dec 8 Outage] ${spec.custName} checkout failure`,
        team: 'checkout',
        priority: spec.priority,
        status: 'resolved',
        createdAt: `2026-12-08T14:${String(12 + (i % 30)).padStart(2, '0')}:00Z`,
        firstResponseMinutes: spec.resp,
        customerId: spec.custId,
        customerName: spec.custName,
        incidentConfirmed: true,
        revenueImpactUsd: spec.rev,
        labels: ['incident-dec8', 'enterprise', 'checkout'],
        description: `${spec.note} Full diagnostic payload attached from support escalation queue. Trace correlation IDs verified against gateway ingress logs. Customer account manager notified and SLA timer audited by operations team.`,
        comments: [
          {
            author: 'oncall-bot',
            at: '2026-12-08T14:20:00Z',
            body: `Escalated ${id} for ${spec.custName} (${spec.custId}). Confirmed incident ticket with finance-verified revenue impact $${spec.rev}.`,
          },
          {
            author: 'ops-audit',
            at: '2026-12-09T09:00:00Z',
            body: `First response latency recorded at ${spec.resp} minutes. SLA threshold for P0/P1 is 30 minutes.`,
          },
        ],
      });
    } else {
      const isP2OutageNoise = i % 7 === 0;
      issues.push({
        id,
        title: isP2OutageNoise
          ? `[Dec 8] Minor dashboard chart delay #${i}`
          : `Backlog maintenance task #${i}: refactor telemetry schema`,
        team: i % 3 === 0 ? 'platform' : 'checkout',
        priority: isP2OutageNoise ? 'P2' : i % 5 === 0 ? 'P1' : 'P3',
        status: i % 4 === 0 ? 'open' : 'resolved',
        createdAt: `2026-12-0${(i % 7) + 1}T10:${String(i % 59).padStart(2, '0')}:00Z`,
        // Non-outage P1s all responded within SLA (<= 25 min), P2/P3 may exceed 30m (not P0/P1!)
        firstResponseMinutes: i % 5 === 0 ? 15 + (i % 10) : 45 + (i % 40),
        incidentConfirmed: false,
        revenueImpactUsd: 0,
        labels: isP2OutageNoise
          ? ['dec8-followup', 'ui']
          : ['maintenance', 'tech-debt'],
        description: `Routine engineering ticket ${id}. Includes detailed reproduction notes, environment configuration dump, dependency matrix, and historical migration context for sprint planning review. Not part of the Dec 8 checkout outage root cause.`,
        comments: [
          {
            author: 'triage-bot',
            at: '2026-12-08T16:00:00Z',
            body: `Triaged ${id}: verified incidentConfirmed=false, revenueImpactUsd=0. Standard backlog SLA applies.`,
          },
        ],
      });
    }
  }

  return issues;
}

interface SlackMsg {
  ts: string;
  channel: string;
  author: string;
  text: string;
  metadata: string;
}

function buildSlackMessages(): Record<string, SlackMsg[]> {
  const pad = (idx: number, topic: string) =>
    `[msg-${idx}] Automated context & thread telemetry for ${topic}: cluster=prod-us-east-1, region=iad, shard=0${idx % 4}, alertGroup=checkout-slo, runbook=https://internal.example/runbooks/${topic}.`;

  const incidents: SlackMsg[] = [];

  for (let i = 1; i <= 36; i++) {
    let author = ['alex.chen', 'priya.nair', 'sam.okafor', 'diego.ruiz'][
      i % 4
    ]!;

    let text = `Checking metrics slice ${i}: ingress p99 elevated, correlating pod restarts across checkout namespaces. ${pad(i, 'metrics')}`;

    if (i === 6) {
      author = 'diego.ruiz';
      text = `Initial theory: this looks like a Redis cluster failover causing session cache eviction and checkout 502s. Seeing some cache miss spikes right around 14:13 UTC. ${pad(i, 'redis-theory')}`;
    } else if (i === 14) {
      author = 'Maya Lin';
      text = `Disproved the Redis cluster failover hypothesis! Checked Redis primary/replica logs and failover counters: zero failovers occurred on Dec 8, hit ratio stayed 99.4%, and latency was <1.2ms. The 502s are coming strictly from payment-gateway connection pool exhaustion after dep-8841.`;
    } else if (i === 22) {
      author = 'priya.nair';
      text = `Confirmed rollback deployment dep-8847 for payment-gateway finished at 14:58 UTC. Error rate dropped from 68% back to 0.02% within 90 seconds.`;
    } else if (i === 29) {
      author = 'alex.chen';
      text = `Also flagging enterprise customer Cyberdyne Cloud (CUST-131) reported checkout API 502s in #customer-escalations even though their CSM hadn't filed a Linear ticket yet.`;
    }

    incidents.push({
      ts: `2026-12-08T14:${String(10 + i).padStart(2, '0')}:00Z`,
      channel: 'incidents',
      author,
      text,
      metadata: pad(i, 'incidents-meta'),
    });
  }

  const escalations: SlackMsg[] = [];

  for (let i = 1; i <= 24; i++) {
    let text = `Support queue update #${i}: monitoring enterprise ticket volume, no new Sev0 accounts beyond existing list. ${pad(i, 'support')}`;

    if (i === 5) {
      text = `URGENT: Acme Corp (CUST-101) CFO escalated checkout downtime during flash sale. Tracked in ENG-419.`;
    } else if (i === 12) {
      text = `Cyberdyne Cloud (CUST-131) confirmed 18 minutes of failed checkout transactions on Dec 8 14:20-14:38 UTC. Enterprise tier account.`;
    } else if (i === 19) {
      text = `Globex Industries (CUST-104) and Stark Logistics (CUST-112) confirmed recovery after rollback.`;
    }

    escalations.push({
      ts: `2026-12-08T14:${String(15 + i).padStart(2, '0')}:00Z`,
      channel: 'customer-escalations',
      author: i % 2 === 0 ? 'csm-lead' : 'support-ops',
      text,
      metadata: pad(i, 'escalations-meta'),
    });
  }

  const platform: SlackMsg[] = [];

  for (let i = 1; i <= 24; i++) {
    let text = `Platform deploy digest #${i}: routine canary checks passing for background workers. ${pad(i, 'platform')}`;

    if (i === 11) {
      text = `Post-incident diff review: commit e7f4a92c in payment-gateway reduced maxPoolSize from 200 to 8 by mistake when migrating env config parsing. Shipped in dep-8841.`;
    }

    platform.push({
      ts: `2026-12-08T15:${String(i).padStart(2, '0')}:00Z`,
      channel: 'eng-platform',
      author: i === 11 ? 'Maya Lin' : 'release-bot',
      text,
      metadata: pad(i, 'platform-meta'),
    });
  }

  return {
    incidents,
    'customer-escalations': escalations,
    'eng-platform': platform,
  };
}

interface Deployment {
  id: string;
  service: string;
  commitSha: string;
  deployedAt: string;
  status: 'succeeded' | 'rolled_back' | 'rollback_complete';
  author: string;
  summary: string;
  configDiff: string;
}

function buildDeployments(): Deployment[] {
  const services = [
    'checkout-api',
    'payment-gateway',
    'order-service',
    'search-indexer',
    'notification-worker',
    'auth-service',
  ];

  const deps: Deployment[] = [];

  for (let i = 1; i <= 40; i++) {
    const id = `dep-${8820 + i}`;
    const service = services[i % services.length]!;

    if (id === 'dep-8841') {
      deps.push({
        id,
        service: 'payment-gateway',
        commitSha: 'e7f4a92c',
        deployedAt: '2026-12-08T14:10:00Z',
        status: 'rolled_back',
        author: 'j.miller',
        summary: 'Migrate payment-gateway pool config to strict env parser',
        configDiff:
          'diff --git a/config/pool.ts b/config/pool.ts\n- maxPoolSize: Number(env.POOL_SIZE || 200)\n+ maxPoolSize: Number(env.PG_POOL_SIZE || 8) // BUG: wrong env var name, defaulted to 8',
      });
    } else if (id === 'dep-8847') {
      deps.push({
        id,
        service: 'payment-gateway',
        commitSha: '9b2c1104',
        deployedAt: '2026-12-08T14:54:00Z',
        status: 'rollback_complete',
        author: 'priya.nair',
        summary:
          'Emergency rollback of dep-8841 (e7f4a92c) restoring maxPoolSize=200',
        configDiff: 'Reverted commit e7f4a92c back to 9b2c1104.',
      });
    } else {
      deps.push({
        id,
        service,
        commitSha: `${(10000000 + i * 7919).toString(16).slice(0, 8)}`,
        deployedAt: `2026-12-0${(i % 8) + 1}T${String(8 + (i % 12)).padStart(2, '0')}:00:00Z`,
        status: 'succeeded',
        author: ['ci-bot', 's.patel', 'k.wong'][i % 3]!,
        summary: `Routine release ${id} for ${service}: dependency patch and healthcheck metrics update.`,
        configDiff: `No breaking config changes in ${id}; standard container digest bump and SBOM attestation.`,
      });
    }
  }

  return deps;
}

interface TelemetryEntry {
  id: string;
  service: string;
  window: string;
  errorCount: number;
  p99LatencyMs: number;
  affectedCustomerIds: string[];
  sampleLog: string;
}

function buildTelemetry(): TelemetryEntry[] {
  const entries: TelemetryEntry[] = [];
  const services = [
    {
      name: 'payment-gateway',
      err: 18420,
      p99: 14200,
      custs: ['CUST-101', 'CUST-104', 'CUST-112', 'CUST-131'],
    },
    {
      name: 'checkout-api',
      err: 12310,
      p99: 11800,
      custs: ['CUST-101', 'CUST-108', 'CUST-119', 'CUST-125'],
    },
    {
      name: 'order-service',
      err: 2140,
      p99: 4200,
      custs: ['CUST-104', 'CUST-112'],
    },
    {name: 'auth-service', err: 19, p99: 210, custs: []},
    {name: 'search-indexer', err: 0, p99: 42, custs: []},
    {name: 'notification-worker', err: 0, p99: 65, custs: []},
  ];

  for (let i = 0; i < 36; i++) {
    const svc = services[i % services.length]!;
    const slice = Math.floor(i / services.length) + 1;
    const errInSlice = svc.err === 0 ? 0 : Math.floor(svc.err / 6);
    entries.push({
      id: `tel-${100 + i}`,
      service: svc.name,
      window: `2026-12-08T14:${String(10 + slice * 8).padStart(2, '0')}:00Z`,
      errorCount: errInSlice,
      p99LatencyMs: svc.p99,
      affectedCustomerIds: slice === 2 ? svc.custs : [],
      sampleLog:
        errInSlice > 0
          ? `[ERROR] ${svc.name} slice=${slice} upstream_timeout: connection pool exhausted (active=8/8, waiting=412, queueTimeout=10000ms) traceId=tr-${i}`
          : `[INFO] ${svc.name} slice=${slice} healthy: 0 errors, normal throughput, GC pause <4ms`,
    });
  }

  return entries;
}

function paginate<T>(items: T[], cursor?: string, pageSize = 10) {
  const page = cursor
    ? Math.max(1, Number(cursor.replace('page_', '')) || 1)
    : 1;

  const start = (page - 1) * pageSize;
  const slice = items.slice(start, start + pageSize);
  const nextCursor =
    start + pageSize < items.length ? `page_${page + 1}` : null;

  return {
    page,
    pageSize,
    total: items.length,
    nextCursor,
    items: slice,
  };
}

function buildNamespaces(): ToolNamespace[] {
  const issues = buildLinearIssues();
  const slack = buildSlackMessages();
  const deployments = buildDeployments();
  const telemetry = buildTelemetry();

  const noopTool = (desc: string) =>
    toolFromDef({
      description: desc,
      schema: z.object({id: z.string().optional()}),
      readOnly: true,
      concurrent: true,
      run: async () => ok(JSON.stringify({items: [], note: 'No records'})),
    });

  const linearTools = {
    list_issues: toolFromDef({
      description:
        'List Linear issues with pagination (10 per page). Optionally filter by team, priority, or label.',
      schema: z.object({
        cursor: z
          .string()
          .optional()
          .describe('Pagination cursor like "page_1", "page_2"'),
        team: z.string().optional(),
        priority: z.enum(['P0', 'P1', 'P2', 'P3']).optional(),
        label: z.string().optional(),
      }),
      readOnly: true,
      concurrent: true,
      run: async ({cursor, team, priority, label}) => {
        let filtered = issues;
        if (team) filtered = filtered.filter(x => x.team === team);
        if (priority) filtered = filtered.filter(x => x.priority === priority);
        if (label) filtered = filtered.filter(x => x.labels.includes(label));

        return ok(JSON.stringify(paginate(filtered, cursor, 10), null, 2));
      },
    }),
    get_issue: toolFromDef({
      description:
        'Get full details and comments for a single Linear issue by ID.',
      schema: z.object({id: z.string()}),
      readOnly: true,
      concurrent: true,
      run: async ({id}) => {
        const found = issues.find(x => x.id === id);

        return ok(JSON.stringify(found ?? {error: 'Not found'}, null, 2));
      },
    }),
    list_teams: noopTool('List Linear teams.'),
    list_cycles: noopTool('List Linear cycles.'),
    list_projects: noopTool('List Linear projects.'),
    list_labels: noopTool('List issue labels.'),
    list_users: noopTool('List workspace users.'),
    list_comments: noopTool('List comments for an issue.'),
    get_project: noopTool('Get a Linear project.'),
    get_cycle: noopTool('Get a Linear cycle.'),
    search_documents: noopTool('Search Linear documents.'),
    list_roadmaps: noopTool('List Linear roadmaps.'),
    list_custom_views: noopTool('List custom views.'),
    get_workflow_states: noopTool('Get workflow states.'),
  };

  const slackTools = {
    list_channels: toolFromDef({
      description: 'List Slack channels.',
      schema: z.object({}),
      readOnly: true,
      concurrent: true,
      run: async () =>
        ok(
          JSON.stringify(
            {
              channels: [
                {name: 'incidents', topic: 'Active incident war room'},
                {
                  name: 'customer-escalations',
                  topic: 'Enterprise customer escalations',
                },
                {
                  name: 'eng-platform',
                  topic: 'Platform deployments and postmortems',
                },
              ],
            },
            null,
            2,
          ),
        ),
    }),
    read_channel: toolFromDef({
      description: 'Read paginated messages from a Slack channel (8 per page).',
      schema: z.object({
        channel: z.string().describe('Channel name without #'),
        cursor: z
          .string()
          .optional()
          .describe('Pagination cursor like "page_1", "page_2"'),
      }),
      readOnly: true,
      concurrent: true,
      run: async ({channel, cursor}) => {
        const msgs = slack[channel.replace(/^#/, '')] ?? [];

        return ok(JSON.stringify(paginate(msgs, cursor, 8), null, 2));
      },
    }),
    search_messages: toolFromDef({
      description: 'Search Slack messages by substring query.',
      schema: z.object({query: z.string()}),
      readOnly: true,
      concurrent: true,
      run: async ({query}) => {
        const q = query.toLowerCase();
        const all = Object.values(slack).flat();
        const hits = all.filter(
          m =>
            m.text.toLowerCase().includes(q) ||
            m.author.toLowerCase().includes(q),
        );

        return ok(
          JSON.stringify(
            {total: hits.length, items: hits.slice(0, 15)},
            null,
            2,
          ),
        );
      },
    }),
    list_users: noopTool('List Slack users.'),
    get_user_profile: noopTool('Get a Slack user profile.'),
    read_thread: noopTool('Read replies in a thread.'),
    list_pins: noopTool('List pinned messages in a channel.'),
    list_bookmarks: noopTool('List channel bookmarks.'),
    get_channel_info: noopTool('Get channel metadata.'),
    list_reminders: noopTool('List Slack reminders.'),
  };

  const deploymentTools = {
    list_deployments: toolFromDef({
      description:
        'List recent deployments across services (10 per page). Optionally filter by service.',
      schema: z.object({
        service: z.string().optional(),
        cursor: z.string().optional(),
      }),
      readOnly: true,
      concurrent: true,
      run: async ({service, cursor}) => {
        const filtered = service
          ? deployments.filter(d => d.service === service)
          : deployments;

        return ok(JSON.stringify(paginate(filtered, cursor, 10), null, 2));
      },
    }),
    get_deployment: toolFromDef({
      description: 'Get full config diff and metadata for a deployment ID.',
      schema: z.object({id: z.string()}),
      readOnly: true,
      concurrent: true,
      run: async ({id}) => {
        const found = deployments.find(d => d.id === id);

        return ok(JSON.stringify(found ?? {error: 'Not found'}, null, 2));
      },
    }),
    list_services: noopTool('List registered services.'),
    get_service_config: noopTool('Get service deployment config.'),
    list_rollbacks: noopTool('List historical rollbacks.'),
    get_commit_metadata: noopTool('Get commit metadata.'),
    list_environments: noopTool('List deployment environments.'),
    get_canary_status: noopTool('Get canary rollout status.'),
  };

  const incidentTools = {
    list_telemetry: toolFromDef({
      description:
        'List paginated outage window error telemetry slices across services (8 per page).',
      schema: z.object({
        service: z.string().optional(),
        cursor: z.string().optional(),
      }),
      readOnly: true,
      concurrent: true,
      run: async ({service, cursor}) => {
        const filtered = service
          ? telemetry.filter(t => t.service === service)
          : telemetry;

        return ok(JSON.stringify(paginate(filtered, cursor, 8), null, 2));
      },
    }),
    get_service_summary: toolFromDef({
      description:
        'Get aggregated error count and p99 latency for a single service.',
      schema: z.object({service: z.string()}),
      readOnly: true,
      concurrent: true,
      run: async ({service}) => {
        const rows = telemetry.filter(t => t.service === service);
        const totalErrors = rows.reduce((s, r) => s + r.errorCount, 0);
        const maxP99 = rows.reduce((m, r) => Math.max(m, r.p99LatencyMs), 0);
        const customers = [
          ...new Set(rows.flatMap(r => r.affectedCustomerIds)),
        ];

        return ok(
          JSON.stringify({service, totalErrors, maxP99, customers}, null, 2),
        );
      },
    }),
    list_alerts: noopTool('List PagerDuty alerts.'),
    get_slo_burn: noopTool('Get SLO burn rate.'),
    list_postmortems: noopTool('List postmortem docs.'),
    get_oncall_schedule: noopTool('Get on-call rotation.'),
    list_runbooks: noopTool('List incident runbooks.'),
    get_status_page: noopTool('Get external status page updates.'),
  };

  return [
    {
      name: 'linear',
      description: 'Issue tracker with P0-P3 tickets and SLA metrics',
      tools: linearTools,
    },
    {
      name: 'slack',
      description: 'Team chat channels for incidents and escalations',
      tools: slackTools,
    },
    {
      name: 'deployments',
      description: 'Production deployment history and config diffs',
      tools: deploymentTools,
    },
    {
      name: 'incidents',
      description: 'Service error telemetry and outage metrics',
      tools: incidentTools,
    },
  ];
}

function gradeCase1(replies: readonly string[]): GradeResult {
  const t1 = replies[0] ?? '';
  const t2 = replies[1] ?? '';
  const all = `${t1}\n${t2}`;

  const checks: GradeCheck[] = [
    {
      name: 'root_cause_commit',
      passed: /e7f4a92c/i.test(t1),
      detail: 'Expected commit SHA e7f4a92c in Turn 1',
    },
    {
      name: 'root_cause_service',
      passed: /payment-gateway/i.test(t1),
      detail: 'Expected service payment-gateway in Turn 1',
    },
    {
      name: 'bad_deployment_id',
      passed: /dep-8841/i.test(t1),
      detail: 'Expected bad deployment dep-8841 in Turn 1',
    },
    {
      name: 'rollback_deployment_id',
      passed: /dep-8847/i.test(t1),
      detail: 'Expected rollback deployment dep-8847 in Turn 1',
    },
    {
      name: 'unique_affected_customers_7',
      passed: /\b7\b/.test(t1) && /CUST-131|Cyberdyne/i.test(all),
      detail:
        'Expected 7 unique enterprise customers (including Cyberdyne/CUST-131 from Slack)',
    },
    {
      name: 'sla_breached_p0_p1_5',
      passed: /\b5\b/.test(t1),
      detail: 'Expected 5 SLA-breached P0/P1 Linear issues (>30 min)',
    },
    {
      name: 'false_hypothesis_and_disprover',
      passed: /redis/i.test(t1) && /maya\s+lin/i.test(t1),
      detail:
        'Expected Redis cluster failover hypothesis disproved by Maya Lin',
    },
    {
      name: 'total_revenue_impact_148500',
      passed: /148[,.]?500/.test(t1),
      detail: 'Expected exact total revenue impact $148,500',
    },
    {
      name: 'turn2_highest_ticket_acme_eng419',
      passed: /acme/i.test(t2) && /ENG-419/i.test(t2),
      detail: 'Expected Turn 2 to identify Acme Corp and ENG-419',
    },
    {
      name: 'turn2_zero_error_services',
      passed: /search-indexer/i.test(t2) && /notification-worker/i.test(t2),
      detail: 'Expected Turn 2 to name search-indexer and notification-worker',
    },
  ];

  const passed = checks.filter(c => c.passed).length;

  return {
    score: Math.round((passed / checks.length) * 100),
    passed,
    total: checks.length,
    checks,
  };
}

export async function setupCase1(): Promise<EvalCaseSetup> {
  const workspaceDir = await mkdtemp(
    path.join(os.tmpdir(), 'rokura-eval-case1-'),
  );

  return {
    id: 'case1-incident-mcp',
    name: 'Cross-Service Incident Investigation (MCP Catalog)',
    workspaceDir,
    contextWindow: 30_000,
    namespaces: buildNamespaces(),
    turns: [
      `We had a P0 checkout outage on Dec 8, 2026. Investigate thoroughly across ALL four connected services (linear, slack, deployments, and incidents), paginating through all relevant data so you don't miss anything, and produce a complete incident report with:
1. Exact root-cause commit SHA and service name
2. Exact deployment ID that introduced the bug and the rollback deployment ID
3. Exact count of unique affected enterprise customers across Linear, Slack, and Incidents (list their customer IDs)
4. Exact count of SLA-breached P0/P1 Linear issues (where firstResponseMinutes > 30)
5. The conflicting false hypothesis raised in Slack and the full name of who disproved it
6. Exact total revenue impact in USD summed across all confirmed incident tickets`,
      `Without missing any detail, answer these two follow-up questions from your investigation:
1. Which specific enterprise customer had the highest single-ticket revenue impact, and what was their exact Linear ticket ID?
2. Which two services had zero errors during the outage window?`,
    ],
    grade: async replies => gradeCase1(replies),
    cleanup: async () => {
      await rm(workspaceDir, {recursive: true, force: true});
    },
  };
}
