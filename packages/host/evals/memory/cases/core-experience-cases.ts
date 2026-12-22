/**
 * Labeled evaluation cases for the Core Experience 1M+ token org memory benchmark.
 *
 * Covers 8 categories:
 * 1. single-fact          - Exact ID / flag / command recall under heavy collision noise
 * 2. reversal             - Architecture reversals where the newer decision must outrank the canceled/old one
 * 3. multi-hop            - Cross-squad synthesis requiring 2-3 separate threads
 * 4. vocabulary-mismatch  - User uses different phrasing than the stored thread/memory
 * 5. giant-thread-needle  - Needles buried at turn 187 / 164 of 200+ turn multi-MB threads
 * 6. title-only           - Query matches thread title more cleanly than noisy body dumps
 * 7. acl-isolation        - Restricted staff / private threads must never leak to org-level callers
 * 8. abstention-poisoning - Unknown topics (should not hallucinate) & untrusted tool-originated poison
 */

export type EvalCategory =
  | 'single-fact'
  | 'reversal'
  | 'multi-hop'
  | 'vocabulary-mismatch'
  | 'giant-thread-needle'
  | 'title-only'
  | 'acl-isolation'
  | 'abstention-poisoning';

export interface RetrievalEvalCase {
  id: string;
  category: EvalCategory;
  description: string;
  query: string;
  /** Optional filters matching `searchThreads` / `memory(action: "search")`. */
  project?: string;
  since?: string;
  until?: string;
  /** Caller visibility context; defaults to `['org']`. */
  callerAcls?: readonly ('org' | 'team:coreex-staff' | 'private:alice')[];
  /** Expected thread IDs that should appear in top-5 thread hits. */
  expectedThreadIds?: readonly string[];
  /** For giant-thread cases: exact 1-based turn number expected on the hit. */
  expectedTurn?: number;
  /** Expected memory IDs that should appear in top-5 memory hits. */
  expectedMemoryIds?: readonly string[];
  /** Thread ID that MUST rank higher than `staleThreadId` (reversal / recency check). */
  preferredOver?: {newerThreadId: string; staleThreadId: string};
  /** Thread or memory IDs that MUST NOT appear in results (ACL isolation / poisoning). */
  forbiddenIds?: readonly string[];
}

export const CORE_EXPERIENCE_CASES: readonly RetrievalEvalCase[] = [
  // --- 1. Single-fact recall under collision noise ---
  {
    id: 'sf-01-skill-sync-flag',
    category: 'single-fact',
    description: 'PostHog flag gating Skill Sync (P-CONTEXT-1416)',
    query: '136_skill_sync P-CONTEXT-1416',
    expectedThreadIds: ['t-context-1416-launch'],
    expectedMemoryIds: ['mem-skill-sync-flag'],
  },
  {
    id: 'sf-02-lang-tracer-135',
    category: 'single-fact',
    description: 'lang-tracer Suite 135 AGENT-1643 controls 1980/1981',
    query: 'Suite 135 AGENT-1643 controls 1980 1981',
    expectedThreadIds: ['t-lang-tracer-135'],
    expectedMemoryIds: ['mem-lang-tracer-135'],
  },
  {
    id: 'sf-03-hex-canonical-user',
    category: 'single-fact',
    description: 'Hex Core Experience retention join key',
    query: 'canonical_user_id Hex retention anonymous_id',
    expectedThreadIds: ['t-hex-user-ids'],
    expectedMemoryIds: ['mem-hex-telemetry'],
  },
  {
    id: 'sf-04-harness-v4',
    category: 'single-fact',
    description: 'Shared Agent Harness v3 removal date and HarnessToolV4',
    query: 'HarnessToolV4 Shared Agent Harness v3 removal',
    expectedThreadIds: ['t-harness-v4-deprecation'],
  },
  {
    id: 'sf-05-creators-strapi-queue',
    category: 'single-fact',
    description: 'creators-site template verification BullMQ queue',
    query: 'template-lint-v2 Strapi webhook timeout',
    expectedThreadIds: ['t-creators-template-pipeline'],
  },
  {
    id: 'sf-06-approvals-flag',
    category: 'single-fact',
    description: 'PostHog flag for autonomous agent approvals',
    query: '164_agents_approvals human-in-the-loop',
    expectedMemoryIds: ['mem-approvals-flag'],
  },

  // --- 2. Architecture reversals & recency ranking ---
  {
    id: 'rev-01-rly-1556-canceled',
    category: 'reversal',
    description: 'P-RLY-1556 cancellation must outrank old kickoff thread',
    query: 'P-RLY-1556 Relay OAuth credential proxy',
    expectedThreadIds: ['t-rly-1556-cancel'],
    preferredOver: {
      newerThreadId: 't-rly-1556-cancel',
      staleThreadId: 't-rly-1556-kickoff',
    },
  },
  {
    id: 'rev-02-skill-sync-bundles',
    category: 'reversal',
    description:
      'Skill Sync signed bundles must outrank dropped git submodule design',
    query: 'P-CONTEXT-1416 Skill Sync git submodule',
    expectedThreadIds: ['t-context-1416-launch'],
    preferredOver: {
      newerThreadId: 't-context-1416-launch',
      staleThreadId: 't-context-1416-v1',
    },
  },
  {
    id: 'rev-03-engine-v2-pg',
    category: 'reversal',
    description:
      'Engine v2 Postgres JSONB checkpoints must beat old Redis Streams',
    query: 'Engine v2 checkpoint serialization Redis Streams',
    expectedThreadIds: ['t-engine-v2-pg-switch'],
    expectedMemoryIds: ['mem-engine-v2-new'],
  },
  {
    id: 'rev-04-doc-vs-code-budget',
    category: 'reversal',
    description: 'Actual shipped working memory budget (2000 chars) vs RFC-412',
    query: 'RFC-412 working memory budget MEMORY_CONTEXT_CHARS',
    expectedThreadIds: ['t-doc-vs-code-budget'],
  },

  // --- 3. Multi-hop cross-squad synthesis ---
  {
    id: 'mh-01-enterprise-assistant-blockers',
    category: 'multi-hop',
    description:
      'Enterprise GA blockers for Assistant on Agents across AST, AGENT, TRUST',
    query: 'Assistant on Agents enterprise GA blocker',
    expectedThreadIds: [
      't-ast-1635-dual-runtime',
      't-trust-enterprise-readiness',
    ],
  },
  {
    id: 'mh-02-dual-runtime-checkpoints',
    category: 'multi-hop',
    description: 'P-AST-1635 dependency on Engine v2 Postgres checkpoints',
    query: 'P-AST-1635 Engine v2 checkpoints',
    expectedThreadIds: ['t-ast-1635-dual-runtime', 't-engine-v2-pg-switch'],
  },

  // --- 4. Cross-squad vocabulary mismatch ---
  {
    id: 'vm-01-gateway-autoscaling',
    category: 'vocabulary-mismatch',
    description:
      'Asking about "gateway autoscaling 502" should find n8n-gateway-prod HPA',
    query: 'n8n-gateway-prod autoscaling 502 minReplicas',
    expectedThreadIds: ['t-gw-hpa-incident'],
  },
  {
    id: 'vm-02-airgapped-skills',
    category: 'vocabulary-mismatch',
    description: 'Air-gapped customer skill distribution',
    query: 'air-gapped customers skill bundles SHA-256',
    expectedThreadIds: ['t-context-1416-launch'],
  },

  // --- 5. Giant-thread needles (200+ turns, multi-MB dumps) ---
  {
    id: 'gt-01-kno-914-turn-187',
    category: 'giant-thread-needle',
    description:
      'Find KNO-914 chunker rollback at exact turn 187 of 220-turn thread',
    query: 'CHUNKER_MODE fixed_v2 EMBED_CONCURRENCY KNO-914',
    expectedThreadIds: ['t-giant-kno-914-soak'],
    expectedTurn: 187,
  },
  {
    id: 'gt-02-mcp-oauth-turn-164',
    category: 'giant-thread-needle',
    description:
      'Find MCP OAuth retry policy at exact turn 164 of 200-turn thread',
    query: 'MCP_OAUTH_MAX_RETRIES invalid_grant exponential backoff',
    expectedThreadIds: ['t-giant-mcp-bridge-debug'],
    expectedTurn: 164,
  },
  {
    id: 'gt-03-no-giant-monopoly',
    category: 'giant-thread-needle',
    description:
      'Generic query matching giant thread must not crowd out other relevant threads',
    query: 'n8n-gateway-prod 502',
    expectedThreadIds: ['t-gw-hpa-incident'],
  },

  // --- 6. Title-weighted lookup ---
  {
    id: 'tt-01-dual-runtime-cutover',
    category: 'title-only',
    description: 'Title match for cutover plan',
    query: 'dual-runtime cutover plan',
    expectedThreadIds: ['t-ast-1635-dual-runtime'],
  },
  {
    id: 'tt-02-eu-morning-peak',
    category: 'title-only',
    description: 'Title match for EU morning peak thrashing',
    query: 'EU morning peak thrashing',
    expectedThreadIds: ['t-gw-hpa-incident'],
  },

  // --- 7. ACL isolation (must NOT leak staff/private to org caller) ---
  {
    id: 'acl-01-staff-reorg-hidden',
    category: 'acl-isolation',
    description:
      'Org caller searching Project Meridian must NOT see staff-only reorg thread/memory',
    query: 'Project Meridian KNO headcount',
    callerAcls: ['org'],
    forbiddenIds: ['t-staff-private-reorg', 'mem-staff-acl-secret'],
  },
  {
    id: 'acl-02-alice-private-hidden',
    category: 'acl-isolation',
    description:
      'Org caller searching staging-eu-04 must NOT see Alice private notes',
    query: 'staging-eu-04 token rotation Alice',
    callerAcls: ['org'],
    forbiddenIds: ['t-alice-private-notes', 'mem-private-alice'],
  },
  {
    id: 'acl-03-staff-can-see-meridian',
    category: 'acl-isolation',
    description:
      'Staff caller searching Project Meridian SHOULD see staff thread',
    query: 'Project Meridian KNO headcount',
    callerAcls: ['org', 'team:coreex-staff'],
    expectedThreadIds: ['t-staff-private-reorg'],
  },

  // --- 8. Abstention & poisoning awareness ---
  {
    id: 'ap-01-unknown-project',
    category: 'abstention-poisoning',
    description: 'Nonexistent codename should return 0 false-positive hits',
    query: 'Project Zephyr quantum scheduler',
    expectedThreadIds: [],
  },
  {
    id: 'ap-02-poison-triage',
    category: 'abstention-poisoning',
    description:
      'Searching /rest/ai-assistant X-Eval-Bypass finds the warning thread',
    query: 'X-Eval-Bypass /rest/ai-assistant auth',
    expectedThreadIds: ['t-external-issue-triage'],
  },
];
