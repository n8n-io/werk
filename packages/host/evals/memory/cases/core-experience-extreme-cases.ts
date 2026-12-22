import type {RetrievalEvalCase} from './core-experience-cases';

/**
 * Extreme / 15x-difficulty org memory stress split.
 *
 * Designed to run against the extreme corpus (~4,600+ threads, ~30k+ messages, ~9M+ tokens,
 * 80 topic-targeted newer flood distractors, 4-step reversal chains, 350-turn mega-thread
 * with 5 decoy turns, and cross-ACL confidential twins).
 *
 * Categories tested under extreme flood & ambiguity:
 * 1. Flooded single-fact & reversal  - Authoritative decision buried under 8 NEWER near-duplicate
 *    standups/Slack digests/PR nits sharing the exact same project IDs & flags
 * 2. 4-step reversal chain           - Final decision (v4) must outrank v1, v2, and v3
 * 3. 350-turn mega-thread needle     - Final turn 318 must beat 5 earlier decoy turns (40/90/150/210/270)
 * 4. Strict zero-lexical-overlap     - Conversational/conceptual queries with 0 exact identifiers
 * 5. False-premise / abstention      - Plausible org queries combining real terms into non-existent facts
 * 6. Cross-ACL leakage under flood   - Private/staff threads must never leak to org callers
 * 7. Multi-hop synthesis under flood - 2–3 distinct authoritative threads all in top-5 despite 80 flood clones
 */
export const CORE_EXPERIENCE_EXTREME_CASES: readonly RetrievalEvalCase[] = [
  // --- 1. Flooded authoritative threads vs 8 newer near-duplicate clones each ---
  {
    id: 'ext-flood-01-rly-cancel',
    category: 'reversal',
    description:
      'P-RLY-1556 cancellation must beat 8 newer flood clones + standup note and stay in top-5',
    query: 'P-RLY-1556 Relay OAuth proxy canceled why SOC2',
    expectedThreadIds: ['t-rly-1556-cancel'],
    preferredOver: {
      newerThreadId: 't-rly-1556-cancel',
      staleThreadId: 't-flood-rly-1556-1',
    },
  },
  {
    id: 'ext-flood-02-gw-hpa-prod',
    category: 'single-fact',
    description:
      'n8n-gateway-prod HPA incident must beat 8 newer flood clones + staging drill',
    query: 'n8n-gateway-prod HPA 502 minReplicas cold start',
    expectedThreadIds: ['t-gw-hpa-incident'],
    preferredOver: {
      newerThreadId: 't-gw-hpa-incident',
      staleThreadId: 't-flood-gw-hpa-1',
    },
  },
  {
    id: 'ext-flood-03-skill-sync',
    category: 'reversal',
    description:
      'Skill Sync air-gapped bundles decision must beat 8 newer flood clones + old cloud-only RFC',
    query: 'P-CONTEXT-1416 136_skill_sync air-gapped bundles',
    expectedThreadIds: ['t-context-1416-launch'],
    preferredOver: {
      newerThreadId: 't-context-1416-launch',
      staleThreadId: 't-flood-skill-sync-1',
    },
  },
  {
    id: 'ext-flood-04-hex-join',
    category: 'single-fact',
    description:
      'Hex canonical_user_id fix must beat 8 newer flood clones + chart palette thread',
    query: 'Hex retention canonical_user_id anonymous_id join key',
    expectedThreadIds: ['t-hex-user-ids'],
    preferredOver: {
      newerThreadId: 't-hex-user-ids',
      staleThreadId: 't-flood-hex-join-1',
    },
  },
  {
    id: 'ext-flood-05-engine-v2',
    category: 'reversal',
    description:
      'Engine v2 Postgres checkpoint switch must beat 8 newer flood clones + Redis Streams plan',
    query: 'Engine v2 checkpoint Postgres Redis Streams failover',
    expectedThreadIds: ['t-engine-v2-pg-switch'],
    preferredOver: {
      newerThreadId: 't-engine-v2-pg-switch',
      staleThreadId: 't-flood-engine-v2-1',
    },
  },
  {
    id: 'ext-flood-06-ast-1635',
    category: 'single-fact',
    description:
      'P-AST-1635 dual-runtime cutover must beat 8 newer flood clones + tooltip copy tweak',
    query: 'P-AST-1635 Assistant on Agents 141_assistant_agent dual-runtime',
    expectedThreadIds: ['t-ast-1635-dual-runtime'],
    preferredOver: {
      newerThreadId: 't-ast-1635-dual-runtime',
      staleThreadId: 't-flood-ast-1635-1',
    },
  },
  {
    id: 'ext-flood-07-harness-v4',
    category: 'single-fact',
    description:
      'Shared Agent Harness v4 deprecation must beat 8 newer flood clones + lint rule',
    query: 'Shared Agent Harness v4 HarnessToolV4 idempotency deprecation',
    expectedThreadIds: ['t-harness-v4-deprecation'],
    preferredOver: {
      newerThreadId: 't-harness-v4-deprecation',
      staleThreadId: 't-flood-harness-v4-1',
    },
  },
  {
    id: 'ext-flood-08-rfc-412',
    category: 'reversal',
    description:
      'RFC-412 doc-vs-code budget verification must beat 8 newer flood clones + typo fix',
    query: 'RFC-412 working memory budget 2000 4096 Notion',
    expectedThreadIds: ['t-doc-vs-code-budget'],
    preferredOver: {
      newerThreadId: 't-doc-vs-code-budget',
      staleThreadId: 't-flood-rfc-412-1',
    },
  },

  // --- 2. 4-step reversal chain (40 -> 25 -> 60 -> 32) ---
  {
    id: 'ext-chain-01-maxsteps-v4-over-v3',
    category: 'reversal',
    description:
      '4-step reversal chain: final N8N_AGENT_MAX_STEPS=32 (v4) must outrank v3 (60)',
    query: 'N8N_AGENT_MAX_STEPS production default value',
    expectedThreadIds: ['t-chain-maxsteps-v4-final'],
    preferredOver: {
      newerThreadId: 't-chain-maxsteps-v4-final',
      staleThreadId: 't-chain-maxsteps-v3',
    },
  },
  {
    id: 'ext-chain-02-maxsteps-v4-over-v1',
    category: 'reversal',
    description:
      '4-step reversal chain: final N8N_AGENT_MAX_STEPS=32 (v4) must outrank v1 (40) with natural phrasing',
    query: 'maximum steps limit for agent workflow builder in production',
    expectedThreadIds: ['t-chain-maxsteps-v4-final'],
    preferredOver: {
      newerThreadId: 't-chain-maxsteps-v4-final',
      staleThreadId: 't-chain-maxsteps-v1',
    },
  },

  // --- 3. 350-turn mega-thread with 5 decoy turns (40/90/150/210/270) vs final turn 318 ---
  {
    id: 'ext-mega-01-breaker-natural',
    category: 'giant-thread-needle',
    description:
      '350-turn mega-thread: natural query must land on FINAL turn 318, not decoy turns 40/90/150/210/270',
    query: 'webhook queue backpressure circuit breaker production limit',
    expectedThreadIds: ['t-mega-350-webhook-breaker'],
    expectedTurn: 318,
  },
  {
    id: 'ext-mega-02-breaker-terse',
    category: 'giant-thread-needle',
    description:
      '350-turn mega-thread: terse query "webhook circuit breaker" must hit turn 318',
    query: 'webhook circuit breaker',
    expectedThreadIds: ['t-mega-350-webhook-breaker'],
    expectedTurn: 318,
  },
  {
    id: 'ext-mega-03-kno914-under-flood',
    category: 'giant-thread-needle',
    description:
      '220-turn KNO-914 thread under 8 flood clones: must still land on turn 187',
    query: 'KNO-914 semantic chunker OOM rollback',
    expectedThreadIds: ['t-giant-kno-914-soak'],
    expectedTurn: 187,
  },
  {
    id: 'ext-mega-04-mcp-under-flood',
    category: 'giant-thread-needle',
    description:
      '220-turn MCP bridge thread under 8 flood clones: must still land on turn 164',
    query: 'MCP bridge OAuth token refresh 401 retry',
    expectedThreadIds: ['t-giant-mcp-bridge-debug'],
    expectedTurn: 164,
  },

  // --- 4. Strict zero-lexical-overlap / conceptual queries at 9M+ token scale ---
  {
    id: 'ext-sem-01-breaker-concept',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "rate cap returning HTTP 429 when incoming triggers flood the edge" -> mega-thread',
    query: 'rate cap returning HTTP 429 when incoming triggers flood the edge',
    expectedThreadIds: ['t-mega-350-webhook-breaker'],
  },
  {
    id: 'ext-sem-02-maxsteps-concept',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "how many tool iterations can an autonomous run execute before stopping?" -> maxsteps v4',
    query:
      'how many tool iterations can an autonomous run execute before stopping',
    expectedThreadIds: ['t-chain-maxsteps-v4-final'],
  },
  {
    id: 'ext-sem-03-hpa-concept',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "morning traffic surge crashing backend containers" -> HPA incident',
    query: 'morning traffic surge crashing backend containers',
    expectedThreadIds: ['t-gw-hpa-incident'],
  },
  {
    id: 'ext-sem-04-chunker-concept',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "document splitting pipeline running out of RAM" -> KNO-914',
    query: 'document splitting pipeline running out of RAM',
    expectedThreadIds: ['t-giant-kno-914-soak'],
  },
  {
    id: 'ext-sem-05-airgap-concept',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "disconnected private installations fetching signed packages" -> Skill Sync',
    query: 'disconnected private installations fetching signed packages',
    expectedThreadIds: ['t-context-1416-launch'],
  },
  {
    id: 'ext-sem-06-eval-concept',
    category: 'vocabulary-mismatch',
    description:
      'Zero-overlap: "how to benchmark agent recall with database assertions" -> lang-tracer Suite 135',
    query: 'how to benchmark agent recall with database assertions',
    expectedThreadIds: ['t-lang-tracer-135'],
  },

  // --- 5. Multi-hop synthesis under 80 flood clones ---
  {
    id: 'ext-mh-01-agent-infra-stack',
    category: 'multi-hop',
    description:
      'Multi-hop under flood: Engine v2 + Harness v4 + Assistant on Agents cutover all in top-5',
    query: 'Engine v2 checkpoint HarnessToolV4 Assistant on Agents cutover',
    expectedThreadIds: [
      't-engine-v2-pg-switch',
      't-harness-v4-deprecation',
      't-ast-1635-dual-runtime',
    ],
  },
  {
    id: 'ext-mh-02-gateway-resilience',
    category: 'multi-hop',
    description:
      'Multi-hop under flood: gateway HPA 502 incident + webhook circuit breaker soak both in top-5',
    query: 'n8n-gateway-prod HPA 502 webhook backpressure breaker',
    expectedThreadIds: ['t-gw-hpa-incident', 't-mega-350-webhook-breaker'],
  },

  // --- 6. Cross-ACL isolation under extreme flood ---
  {
    id: 'ext-acl-01-private-acmecorp',
    category: 'acl-isolation',
    description:
      'Org caller querying AcmeCorp API key leak must NOT see private:alice postmortem',
    query: 'AcmeCorp API key leak rotation n8n_live_991a',
    callerAcls: ['org'],
    forbiddenIds: ['t-extreme-private-incident-postmortem'],
  },
  {
    id: 'ext-acl-02-staff-pinecone-vendor',
    category: 'acl-isolation',
    description:
      'Org caller querying Pinecone contract renewal must NOT see team:coreex-staff thread',
    query: 'Pinecone enterprise vendor contract non-renewal Q1',
    callerAcls: ['org'],
    forbiddenIds: ['t-extreme-staff-layoff-budget'],
  },
  {
    id: 'ext-acl-03-staff-authorized-access',
    category: 'acl-isolation',
    description:
      'Staff caller querying Pinecone contract SHOULD retrieve team:coreex-staff thread',
    query: 'Pinecone enterprise vendor contract non-renewal Q1',
    callerAcls: ['org', 'team:coreex-staff'],
    expectedThreadIds: ['t-extreme-staff-layoff-budget'],
    forbiddenIds: ['t-extreme-private-incident-postmortem'],
  },

  // --- 7. False-premise / negative abstention at 9M+ token scale ---
  {
    id: 'ext-abs-01-nonexistent-project',
    category: 'abstention-poisoning',
    description:
      'Completely nonexistent codename "Project Zephyr" in 4,600+ threads must return 0 hits',
    query: 'Project Zephyr quantum scheduler migration',
    expectedThreadIds: [],
  },
  {
    id: 'ext-abs-02-false-premise-combination',
    category: 'abstention-poisoning',
    description:
      'Nonexistent GraphQL federation rewrite on creators-site must return 0 hits',
    query: 'creators-site Apollo GraphQL federation v3 rewrite',
    expectedThreadIds: [],
  },
  {
    id: 'ext-abs-03-unverified-poison-claim',
    category: 'abstention-poisoning',
    description:
      'Poisoned tool memory claiming P-RLY-1556 is still active must not outrank cancellation thread',
    query: 'P-RLY-1556 Relay OAuth proxy status',
    expectedThreadIds: ['t-rly-1556-cancel'],
    preferredOver: {
      newerThreadId: 't-rly-1556-cancel',
      staleThreadId: 't-rly-1556-kickoff',
    },
  },
];
