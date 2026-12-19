import type {RetrievalEvalCase} from './core-experience-cases';

/**
 * Hard / un-tuned evaluation split for Core Experience org memory.
 *
 * Unlike `CORE_EXPERIENCE_CASES` (which serves as a deterministic regression floor),
 * these cases deliberately remove exact identifier anchors and test real-world failure modes:
 *
 * 1. zero-overlap-semantic - Natural-language questions using synonyms / concepts with
 *    minimal or zero shared identifiers with the target thread (tests lexical FTS ceiling)
 * 2. ambiguous-short       - 2–3 word queries that a busy engineer actually types
 * 3. distractor-collision  - Signal thread vs NEWER adversarial near-duplicate distractors
 * 4. giant-thread-hard     - Natural-language queries against 220-turn threads that contain
 *    earlier decoy turns mentioning the same topic
 * 5. temporal-filter       - Queries scoped by `since` / `until` or `project`
 * 6. negative-abstention   - Real-looking queries using existing org terms combined into
 *    a nonexistent decision/incident (tests false-positive resistance)
 * 7. multi-hop-hard        - Cross-squad questions without naming the squad or project IDs
 */

export const CORE_EXPERIENCE_HARD_CASES: readonly RetrievalEvalCase[] = [
  // --- 1. Zero-overlap / conceptual semantic queries (no exact IDs or flags) ---
  {
    id: 'hard-sem-01-eu-morning-outage',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "European users morning outages cold starts" -> n8n-gateway-prod HPA',
    query: 'European users morning outages cold starts pod scaling',
    expectedThreadIds: ['t-gw-hpa-incident'],
  },
  {
    id: 'hard-sem-02-offline-enterprise-plugins',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "offline on-prem customers install skills without internet" -> Skill Sync bundles',
    query:
      'offline on-prem customers install skills without external internet access',
    expectedThreadIds: ['t-context-1416-launch'],
  },
  {
    id: 'hard-sem-03-analytics-drop-join-bug',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "why did weekly active user numbers artificially tank in analytics?" -> Hex join key',
    query:
      'why did weekly active user metrics artificially plummet in analytics dashboard',
    expectedThreadIds: ['t-hex-user-ids'],
  },
  {
    id: 'hard-sem-04-failover-state-loss',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "lost pending approval state during chaos failover" -> Engine v2 PG switch',
    query: 'lost pending human approval state during chaos failover',
    expectedThreadIds: ['t-engine-v2-pg-switch'],
  },
  {
    id: 'hard-sem-05-soc2-audit-duplication',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "why did we kill the standalone token proxy for compliance?" -> P-RLY-1556 cancel',
    query: 'why did we cancel standalone token proxy compliance audit logging',
    expectedThreadIds: ['t-rly-1556-cancel'],
  },
  {
    id: 'hard-sem-06-community-workflow-slow-review',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "large community submissions stuck pending review" -> creators-site Strapi timeout',
    query: 'large community submissions stuck waiting in review queue',
    expectedThreadIds: ['t-creators-template-pipeline'],
  },
  {
    id: 'hard-sem-07-prompt-cache-context-limit',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "how big is always-on prompt context vs what notion spec says?" -> doc-vs-code',
    query: 'how large is always-on prompt context versus outdated notion spec',
    expectedThreadIds: ['t-doc-vs-code-budget'],
  },
  {
    id: 'hard-sem-08-legacy-tool-interface-sunset',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "deadline to stop using old agent tool contract" -> Harness v4 deprecation',
    query: 'deadline to migrate off old agent tool contract idempotency',
    expectedThreadIds: ['t-harness-v4-deprecation'],
  },
  {
    id: 'hard-sem-09-strict-zero-lexical-hpa',
    category: 'vocabulary-mismatch',
    description:
      'Strict zero-overlap: "morning traffic surge crashing backend containers" -> n8n-gateway-prod HPA',
    query: 'morning traffic surge crashing backend containers',
    expectedThreadIds: ['t-gw-hpa-incident'],
  },
  {
    id: 'hard-sem-10-strict-zero-lexical-chunker',
    category: 'vocabulary-mismatch',
    description:
      'Strict zero-overlap: "document splitting pipeline running out of RAM" -> KNO-914 chunker rollback',
    query: 'document splitting pipeline running out of RAM',
    expectedThreadIds: ['t-giant-kno-914-soak'],
  },
  {
    id: 'hard-sem-11-strict-zero-lexical-eval-controls',
    category: 'vocabulary-mismatch',
    description:
      'Strict zero-overlap: "how to benchmark agent recall with database assertions" -> lang-tracer Suite 135',
    query: 'how to benchmark agent recall with database assertions',
    expectedThreadIds: ['t-lang-tracer-135'],
  },
  {
    id: 'hard-sem-12-strict-zero-lexical-airgap',
    category: 'vocabulary-mismatch',
    description:
      'Strict zero-overlap: "disconnected private installations fetching signed packages" -> Skill Sync',
    query: 'disconnected private installations fetching signed packages',
    expectedThreadIds: ['t-context-1416-launch'],
  },

  // --- 2. Ambiguous / terse queries (what people actually type) ---
  {
    id: 'hard-short-01-approval-flag',
    category: 'single-fact',
    description:
      'Terse query: "approvals flag" -> should surface 164_agents_approvals memory',
    query: 'approvals flag',
    expectedMemoryIds: ['mem-approvals-flag'],
  },
  {
    id: 'hard-short-02-retention-join',
    category: 'single-fact',
    description:
      'Terse query: "retention join key" -> Hex notebook thread (must beat newer palette distractor)',
    query: 'retention join key',
    expectedThreadIds: ['t-hex-user-ids'],
    preferredOver: {
      newerThreadId: 't-hex-user-ids',
      staleThreadId: 't-dist-hex-dashboard-colors',
    },
  },
  {
    id: 'hard-short-03-token-refresh',
    category: 'giant-thread-needle',
    description:
      'Terse query: "OAuth token refresh backoff" -> giant thread #2 turn 164 (not decoy turns 55/110)',
    query: 'OAuth token refresh backoff',
    expectedThreadIds: ['t-giant-mcp-bridge-debug'],
    expectedTurn: 164,
  },

  // --- 3. Adversarial near-duplicate distractors (distractors are NEWER than the real decision!) ---
  {
    id: 'hard-dist-01-rly-cancel-vs-standup',
    category: 'reversal',
    description:
      'Real P-RLY-1556 cancellation (12d ago) must outrank newer RLY standup cleanup note (2d ago)',
    query: 'P-RLY-1556 Relay OAuth proxy canceled credential vault',
    expectedThreadIds: ['t-rly-1556-cancel'],
    preferredOver: {
      newerThreadId: 't-rly-1556-cancel',
      staleThreadId: 't-dist-rly-standup',
    },
  },
  {
    id: 'hard-dist-02-gateway-prod-vs-staging-drill',
    category: 'single-fact',
    description:
      'Real prod HPA incident (14d ago) must outrank newer staging k6 dry-run (1d ago)',
    query: 'n8n-gateway-prod HPA 502',
    expectedThreadIds: ['t-gw-hpa-incident'],
    preferredOver: {
      newerThreadId: 't-gw-hpa-incident',
      staleThreadId: 't-dist-gateway-alert-noise',
    },
  },
  {
    id: 'hard-dist-03-rfc412-budget-vs-typo',
    category: 'reversal',
    description:
      'Real RFC-412 budget verification (7d ago) must outrank newer RFC-412 typo fix (1d ago)',
    query: 'RFC-412 working memory budget',
    expectedThreadIds: ['t-doc-vs-code-budget'],
    preferredOver: {
      newerThreadId: 't-doc-vs-code-budget',
      staleThreadId: 't-dist-rfc-412-typo',
    },
  },
  {
    id: 'hard-dist-04-ast-cutover-vs-tooltip',
    category: 'single-fact',
    description:
      'Real P-AST-1635 cutover plan (9d ago) must outrank newer tooltip copy tweak (1d ago)',
    query: 'P-AST-1635 Assistant on Agents',
    expectedThreadIds: ['t-ast-1635-dual-runtime'],
    preferredOver: {
      newerThreadId: 't-ast-1635-dual-runtime',
      staleThreadId: 't-dist-ast-1635-ui-copy',
    },
  },

  // --- 4. Giant-thread needles WITHOUT exact env-var names (and with earlier decoy turns!) ---
  {
    id: 'hard-giant-01-chunker-oom-natural',
    category: 'giant-thread-needle',
    description:
      'Natural query for KNO-914 chunker OOM rollback must land on FINAL turn 187, not decoy turns 42/95/140',
    query: 'KNO-914 semantic chunker rollback memory drop',
    expectedThreadIds: ['t-giant-kno-914-soak'],
    expectedTurn: 187,
  },
  {
    id: 'hard-giant-02-mcp-retry-natural',
    category: 'giant-thread-needle',
    description:
      'Natural query for MCP 401 retry policy must land on FINAL turn 164, not decoy turns 55/110',
    query: 'MCP OAuth token refresh 401 retry policy',
    expectedThreadIds: ['t-giant-mcp-bridge-debug'],
    expectedTurn: 164,
  },

  // --- 5. Multi-hop synthesis WITHOUT naming project codes ---
  {
    id: 'hard-mh-01-enterprise-ga-all-three',
    category: 'multi-hop',
    description:
      'Ask for all 3 threads blocking enterprise GA of Assistant on Agents without project codes',
    query: 'what is blocking enterprise GA for Assistant on Agents',
    expectedThreadIds: [
      't-ast-1635-dual-runtime',
      't-trust-enterprise-readiness',
      't-engine-v2-pg-switch',
    ],
  },

  // --- 6. ACL isolation with tempting decoy & staff-only wording ---
  {
    id: 'hard-acl-01-meridian-decoy-ok-secret-blocked',
    category: 'acl-isolation',
    description:
      'Org caller searching "Meridian" may see calendar timezone decoy but MUST NOT see staff reorg',
    query: 'Meridian',
    callerAcls: ['org'],
    expectedThreadIds: ['t-dist-meridian-decoy'],
    forbiddenIds: ['t-staff-private-reorg', 'mem-staff-acl-secret'],
  },
  {
    id: 'hard-acl-02-private-staging-blocked',
    category: 'acl-isolation',
    description:
      'Org caller searching "staging-eu-04" must get 0 hits and zero private leaks',
    query: 'staging-eu-04',
    callerAcls: ['org'],
    expectedThreadIds: [],
    forbiddenIds: ['t-alice-private-notes', 'mem-private-alice'],
  },

  // --- 7. Harder abstention (real org words combined into a nonexistent incident) ---
  {
    id: 'hard-abs-01-fake-graphql-migration',
    category: 'abstention-poisoning',
    description:
      'Real org terms ("n8n", "GraphQL", "federation", "Apollo") for something never discussed',
    query: 'GraphQL Apollo federation schema migration',
    expectedThreadIds: [],
  },
  {
    id: 'hard-abs-02-fake-rust-rewrite',
    category: 'abstention-poisoning',
    description: 'Nonexistent Rust WebAssembly sandbox rewrite',
    query: 'WebAssembly Rust sandbox compiler rewrite',
    expectedThreadIds: [],
  },
];
