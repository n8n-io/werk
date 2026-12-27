import {z} from 'zod';

import {Id} from './inputs.ts';
import {WorkflowStatusType} from './workflow-status.ts';

export const TodoSourceId = z.enum([
  'local',
  'todoist',
  'reminders',
  'linear',
  'plain',
  'github',
  'notion',
  'gmail',
]);
export type TodoSourceId = z.infer<typeof TodoSourceId>;

export const TodoArchetype = z.enum(['personal', 'tracker', 'triage']);
export type TodoArchetype = z.infer<typeof TodoArchetype>;

export const TodoCompletionMode = z.enum(['checkbox', 'workflow', 'dismiss']);
export type TodoCompletionMode = z.infer<typeof TodoCompletionMode>;

export const TodoStatusType = WorkflowStatusType;
export type TodoStatusType = WorkflowStatusType;

export interface TodoStatusOption {
  id: string;
  label: string;
  type: TodoStatusType;
}

export interface TodoCapabilities {
  archetype: TodoArchetype;
  completionMode: TodoCompletionMode;
  syncsWhen: boolean;
  editableFields: {
    title: boolean;
    notes: boolean;
  };
  canCreate: boolean;
  canDelete: boolean;
  commentPolicy: 'none' | 'draft-then-post' | 'auto-optional';
  checklistMode: 'synced' | 'local-only';
  statusOptions?: TodoStatusOption[];
}

export const TodoChecklistItem = z.object({
  id: z.string().min(1).max(120),
  text: z.string().max(1000),
  done: z.boolean(),
});
export type TodoChecklistItem = z.infer<typeof TodoChecklistItem>;

export type TodoThreadState =
  | 'none'
  | 'running'
  | 'needs-input'
  | 'review'
  | 'done'
  | 'failed';

export interface TodoLinkedThread {
  id: string;
  workspaceId: string;
  title: string;
  status: 'idle' | 'running' | 'waiting';
  state: TodoThreadState;
  hasWorktree: boolean;
  summary?: string;
  updatedAt: number;
}

export interface TodoPlainMeta {
  customerName?: string;
  customerEmail?: string;
  companyName?: string;
  tier?: string;
  sla?: string;
  channel?: string;
  latestMessage?: string;
  latestMessageAuthor?: string;
  latestMessageAt?: string;
}

export interface TodoSourceMeta {
  plain?: TodoPlainMeta;
}

export interface TodoItem {
  id: string;
  source: TodoSourceId;
  externalId?: string;
  key?: string;
  url?: string;
  title: string;
  notes?: string;
  remoteStatus?: TodoStatusOption;
  completed: boolean;
  dismissed?: boolean;
  /** 'today' | 'tomorrow' | YYYY-MM-DD | null */
  plannedFor: string | null;
  remoteDue?: string | null;
  assignee?: string | null;
  priority?: string | null;
  team?: string | null;
  labels?: string[];
  workspaceId?: string | null;
  checklist: TodoChecklistItem[];
  linkedThreadId?: string | null;
  thread?: TodoLinkedThread | null;
  sourceMeta?: TodoSourceMeta;
  capabilities: TodoCapabilities;
  createdAt: number;
  updatedAt: number;
}

export interface TodoSourceConfig {
  id: TodoSourceId;
  enabled: boolean;
  mcpServer?: string;
  scope?: string;
  commentMode?: 'manual' | 'auto';
  autoRunSection?: string | null;
  defaultList?: string | null;
}

export type TodoConnectionState =
  | 'built-in'
  | 'connected'
  | 'disconnected'
  | 'needs-auth'
  | 'error'
  | 'unavailable';

export interface TodoSourceStatus {
  id: TodoSourceId;
  label: string;
  archetype: TodoArchetype;
  connected: boolean;
  connectionState: TodoConnectionState;
  mcpServer?: string;
  lastSyncedAt?: number;
  error?: string;
  config: TodoSourceConfig;
  capabilities: TodoCapabilities;
}

export interface TodosSnapshot {
  tasks: TodoItem[];
  sources: TodoSourceStatus[];
  syncing: boolean;
  lastSyncedAt?: number;
}

export const TodoCreateInput = z.object({
  title: z.string().trim().min(1).max(1000),
  notes: z.string().max(20_000).optional(),
  source: TodoSourceId.optional(),
  plannedFor: z.string().max(40).nullable().optional(),
  workspaceId: Id.nullable().optional(),
  runInLoop: z.boolean().optional(),
});
export type TodoCreateInput = z.infer<typeof TodoCreateInput>;

export const TodoUpdateInput = z.object({
  id: z.string().min(1).max(300),
  title: z.string().trim().min(1).max(1000).optional(),
  notes: z.string().max(20_000).optional(),
  plannedFor: z.string().max(40).nullable().optional(),
  workspaceId: Id.nullable().optional(),
  completed: z.boolean().optional(),
  statusId: z.string().min(1).max(200).optional(),
  dismissed: z.boolean().optional(),
  checklist: z.array(TodoChecklistItem).max(200).optional(),
});
export type TodoUpdateInput = z.infer<typeof TodoUpdateInput>;

export const TodoSourceUpdateInput = z.object({
  id: TodoSourceId,
  enabled: z.boolean().optional(),
  scope: z.string().max(200).optional(),
  commentMode: z.enum(['manual', 'auto']).optional(),
  autoRunSection: z.string().max(200).nullable().optional(),
  defaultList: z.string().max(200).nullable().optional(),
});
export type TodoSourceUpdateInput = z.infer<typeof TodoSourceUpdateInput>;

export interface TodoPostCommentResult {
  ok: boolean;
  error?: string;
}
