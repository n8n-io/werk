/**
 * Strongly typed product analytics event catalog.
 *
 * Every event is metadata-only: never include prompts, code, diffs, repo names,
 * file paths, or secrets. Where applicable, resource creation and action events
 * carry a standardized `source` property so human, agent, and bot activity can
 * be segmented cleanly in any analytics backend.
 */

export type TelemetryRuntime =
  | 'desktop-main'
  | 'desktop-server'
  | 'desktop-renderer'
  | 'web'
  | 'cloud-server';

export type TelemetryEnvironment = 'production' | 'development' | 'test';

export interface TelemetrySuperProperties {
  app_version?: string;
  runtime?: TelemetryRuntime;
  platform?: string;
  arch?: string;
  env?: TelemetryEnvironment;
  feature_flags?: Record<string, boolean>;
  /** Renderer only: the sidebar view in front, Recent (Home), a project's threads, or Bots. */
  sidebar_view?: 'recent' | 'project' | 'bots';
  /**
   * Desktop only: the persistent install id (`host_<uuid>`). Sent on every event because
   * `identify()` moves the distinct id to the cloud account, and this is what keeps a signed-in
   * machine's events tied to its install.
   */
  install_id?: string;
}

export interface TelemetryErrorContext {
  error_source:
    | 'react_boundary'
    | 'startup'
    | 'unhandled'
    | 'utility_server'
    | 'updater'
    | 'host_rpc'
    | 'cloud_http'
    | 'model_call'
    | 'tool_execution'
    | 'session_turn'
    | 'ipc';
  handled?: boolean;
  provider?: string;
  model?: string;
  tool_name?: string;
  method?: string;
  status_code?: number;
  exit_code?: number;
}

export interface TelemetryEventMap {
  // Activation & account
  app_opened: {
    is_signed_in: boolean;
    host_mode: 'local-server' | 'in-process' | 'remote-account' | 'web';
    project_count?: number;
    startup_ms?: number;
  };
  onboarding_step_completed: {
    step: string;
  };
  onboarding_completed: {
    imported_from: string;
    providers_configured_count: number;
    mcp_servers_count: number;
  };
  provider_connected: {
    provider: string;
    /** Whether the credential is a subscription plan (Claude / ChatGPT) or an API key. */
    billing: 'plan' | 'api';
    source: 'user' | 'onboarding' | 'import' | 'agent';
  };
  mcp_server_connected: {
    server_id: string;
    auth_type: string;
    source: 'user' | 'onboarding' | 'import' | 'agent';
  };
  mcp_server_removed: {
    server_id: string;
    source: 'user' | 'agent';
  };
  cloud_signed_in: {
    provider: 'google' | 'local' | 'pairing';
    synced_local_data: boolean;
  };
  cloud_signed_out: {
    unexpected: boolean;
  };

  // Workspace & projects
  project_created: {
    source: 'user' | 'onboarding' | 'import';
    has_git_repo: boolean;
    placement: 'local' | 'cloud';
  };
  // Core agent & threads
  thread_created: {
    source: 'user' | 'agent' | 'bot' | 'board' | 'import';
    has_worktree: boolean;
    is_cloud_sandbox: boolean;
  };
  turn_started: {
    provider: string;
    model: string;
    effort?: string;
    has_attachments: boolean;
    is_bot: boolean;
    source: 'user' | 'bot' | 'agent' | 'schedule' | 'event';
  };
  turn_completed: {
    provider: string;
    model: string;
    outcome: 'completed' | 'cancelled' | 'error';
    duration_ms: number;
    time_to_first_token_ms?: number;
    tool_call_count: number;
    input_tokens?: number;
    output_tokens?: number;
    /** At API rates; for `billing: 'plan'` it's what the turn would have cost, not a charge. */
    cost_usd?: number;
    /** Whether the turn ran on a subscription plan (Claude / ChatGPT) or an API key. */
    billing: 'plan' | 'api';
    is_bot: boolean;
  };
  /** A message the user typed and sent from the composer (renderer). */
  message_sent: {
    is_new_thread: boolean;
    has_attachments: boolean;
  };
  turn_steered: {
    mode: 'steer' | 'interrupt' | 'cancel';
  };
  tool_failed: {
    tool_name: string;
    mcp_server?: string;
    error_type: 'tool_error' | 'parse_error' | 'unknown_tool' | 'exception';
  };
  approval_responded: {
    decision: 'approve' | 'deny' | 'always';
    tool_name: string;
  };
  subagent_spawned: {
    custom_model: boolean;
  };

  // Git, worktrees & code review
  worktree_created: {
    kind: 'local' | 'cloud';
    source: 'user' | 'agent' | 'board';
  };
  worktree_merged: {
    source: 'user';
  };
  commit_created: {
    generated_message: boolean;
    source: 'user' | 'agent';
  };
  pr_created: {
    is_draft: boolean;
    source: 'user' | 'agent';
  };
  agent_review_started: {
    mode: 'review' | 'guide';
  };
  conflict_resolved: {
    resolution: 'manual' | 'agent';
  };

  // Bots, routines & board
  bot_created: {
    has_routines: boolean;
    has_triggers: boolean;
    mcp_count: number;
    source: 'user' | 'agent' | 'bot';
  };
  routine_triggered: {
    trigger_type: 'schedule' | 'event';
  };
  board_thread_moved: {
    to_stage: string;
    source: 'user' | 'agent' | 'bot';
  };

  // Workspace features
  artifact_shown: {
    kind: 'page' | 'prototype' | 'code_guide' | 'view';
    source: 'agent';
  };
  terminal_opened: {
    kind: 'local' | 'cloud';
    source: 'user';
  };
  browser_opened: {
    source: 'user' | 'agent';
  };
  skill_used: {
    kind: 'built-in' | 'project' | 'learned' | 'mcp' | 'runner';
  };
  skill_created: {
    source: 'user' | 'agent' | 'skill_pass';
  };
  skill_updated: {
    source: 'user' | 'agent' | 'skill_pass';
  };
  memory_updated: {
    action: 'remember' | 'update' | 'forget' | 'dream';
    source: 'user' | 'agent' | 'dream' | 'observer';
  };
  command_palette_used: {
    mode: 'commands' | 'files';
  };
  feature_flag_changed: {
    flag: string;
    enabled: boolean;
  };

  // Auto-updater
  update_available: {
    version: string;
  };
  update_downloaded: {
    version: string;
  };
  update_installed: {
    version: string;
  };
  update_failed: {
    stage: 'check' | 'download' | 'install';
  };
}

export type TelemetryEventName = keyof TelemetryEventMap;
