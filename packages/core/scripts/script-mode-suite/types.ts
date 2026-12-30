import type {MemoryEntry} from '@n8n-werk/protocol';

import type {ToolNamespace} from '../../src/control/capabilities/tools/tool-catalog.ts';

export type EvalTier = 'large' | 'medium' | 'small';

export interface GradeCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface SuiteGradeResult {
  score: number; // 0..100
  passed: number;
  total: number;
  checks: GradeCheck[];
}

export interface ScriptModeTelemetry {
  steps: number;
  toolCalls: number;
  toolCallsByName: Record<string, number>;
  runScriptCalls: number;
  batchedScriptCalls: number;
  singleOpScriptCalls: number;
  shForFsCalls: number;
  filesParamCalls: number;
  backgroundCalls: number;
  stateUsedCalls: number;
  stateLastUsedCalls: number;
  readImageCalls: number;
  readImagePaths?: string[];
  historyCalls: number;
  runtimeErrors: number;
  errorKinds: Record<string, number>;
  failedEdits: number;
  spilledOutputs: number;
  memoryPauses: number;
  redundantFileReads: number;
  totalOutputBytes: number;
  compactionsObserved: number;
  compactionsResumed: number;
  compactionsReflected: number;
  compactionsFailed: number;
}

export interface GradeContext {
  workspaceDir: string;
  replies: readonly string[];
  telemetry: ScriptModeTelemetry;
  mcpCallsByTurn: readonly number[];
}

export interface SuiteCaseSetup {
  id: string;
  tier: EvalTier;
  name: string;
  sourceThreads: readonly string[];
  targetResets: string;
  workspaceDir: string;
  contextWindow: number;
  maxSteps?: number;
  allowNetwork?: 'off' | 'git' | 'full';
  turns: readonly string[];
  namespaces?: readonly ToolNamespace[];
  memoryEntries?: readonly MemoryEntry[];
  getMcpCallCount?: () => number;
  grade: (ctx: GradeContext) => Promise<SuiteGradeResult>;
  cleanup?: () => Promise<void>;
}

export interface SuiteCaseDefinition {
  id: string;
  tier: EvalTier;
  name: string;
  sourceThreads: readonly string[];
  targetResets: string;
  setup: () => Promise<SuiteCaseSetup>;
}

export interface SuiteCaseMetrics {
  caseId: string;
  tier: EvalTier;
  name: string;
  invalid?: boolean;
  targetResets: string;
  modelId: string;
  memoryModelId: string;
  wallMs: number;
  turnMs: number[];
  llmMs: number;
  toolMs: number;
  mainTokens: {
    input: number;
    cacheRead: number;
    cacheWrite: number;
    output: number;
    reasoning: number;
  };
  memoryTokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
  };
  cacheHitRate: number;
  mainCostUsd: number | null;
  memoryCostUsd: number | null;
  totalCostUsd: number | null;
  telemetry: ScriptModeTelemetry;
  grade: SuiteGradeResult;
  errors: string[];
}

export interface SuiteRunReport {
  label: string;
  timestamp: string;
  modelId: string;
  memoryModelId: string;
  effort: string;
  cases: SuiteCaseMetrics[];
}
