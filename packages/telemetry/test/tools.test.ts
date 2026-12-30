import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  classifyApprovalTarget,
  classifyMcpServerId,
  classifyScriptCatalogCall,
  classifyTelemetryTool,
  createTelemetryClient,
  type TelemetryAdapter,
} from '../src/index.ts';

const CURATED = new Set(['linear', 'posthog', 'google-calendar', 'slack']);

describe('classifyTelemetryTool', () => {
  it('classifies direct built-in tools', () => {
    assert.deepEqual(classifyTelemetryTool('run_script'), {
      tool_name: 'run_script',
      tool_category: 'builtin',
      invocation: 'direct',
    });

    assert.deepEqual(classifyTelemetryTool('find_tools'), {
      tool_name: 'find_tools',
      tool_category: 'builtin',
      invocation: 'direct',
    });
  });

  it('normalizes legacy loop_* aliases to canonical werk_* names', () => {
    assert.deepEqual(
      classifyTelemetryTool('loop_threads', {via: 'call_tool'}),
      {
        tool_name: 'werk_threads',
        tool_category: 'builtin',
        invocation: 'call_tool',
      },
    );
  });

  it('marks call_tool wrapper and unresolved call_tool invocations', () => {
    assert.deepEqual(classifyTelemetryTool('browser_run', {via: 'call_tool'}), {
      tool_name: 'browser_run',
      tool_category: 'builtin',
      invocation: 'call_tool',
    });

    assert.deepEqual(classifyTelemetryTool('call_tool'), {
      tool_name: 'call_tool',
      tool_category: 'builtin',
      invocation: 'call_tool',
    });
  });

  it('buckets curated MCP servers by catalog ID without leaking tool names', () => {
    assert.deepEqual(
      classifyTelemetryTool('mcp__linear__ListIssues', {
        via: 'call_tool',
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'mcp_tool',
        tool_category: 'mcp',
        invocation: 'call_tool',
        mcp_server: 'linear',
      },
    );

    assert.deepEqual(
      classifyTelemetryTool('mcp__Google-Calendar__create_event', {
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'mcp_tool',
        tool_category: 'mcp',
        invocation: 'direct',
        mcp_server: 'google-calendar',
      },
    );
  });

  it('buckets custom/private MCP servers as custom', () => {
    assert.deepEqual(
      classifyTelemetryTool('mcp__acme-internal-payroll__get_salaries', {
        via: 'call_tool',
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'mcp_tool',
        tool_category: 'mcp',
        invocation: 'call_tool',
        mcp_server: 'custom',
      },
    );
  });

  it('buckets mod tools without leaking mod names or mod tool names', () => {
    assert.deepEqual(
      classifyTelemetryTool('Label Desk › set_items', {via: 'call_tool'}),
      {
        tool_name: 'mod_tool',
        tool_category: 'mod',
        invocation: 'call_tool',
      },
    );
  });

  it('buckets unknown or hallucinated tool names as unknown', () => {
    assert.deepEqual(classifyTelemetryTool('secret_customer_repo_tool'), {
      tool_name: 'unknown',
      tool_category: 'unknown',
      invocation: 'direct',
    });
  });

  it('preserves all tool_called properties through the telemetry scrubber', () => {
    const captured: Array<{
      event: string;
      properties: Record<string, unknown>;
    }> = [];

    const adapter: TelemetryAdapter = {
      name: 'recorder',
      capture(event, properties) {
        captured.push({event, properties});
      },
      identify() {},
      reset() {},
      captureException() {},
      setSuperProperties() {},
      setEnabled() {},
      async flush() {},
      async shutdown() {},
    };

    const client = createTelemetryClient({adapter, enabled: true});

    client.track('tool_called', {
      tool_name: 'mcp_tool',
      tool_category: 'mcp',
      invocation: 'call_tool',
      mcp_server: 'posthog',
      outcome: 'error',
      error_type: 'tool_error',
      duration_ms: 142,
      provider: 'anthropic',
      model: 'claude-opus-4-6',
      is_bot: false,
      is_subagent: false,
    });

    client.track('tool_called', {
      tool_name: 'run_script',
      tool_category: 'builtin',
      invocation: 'direct',
      outcome: 'ok',
      duration_ms: 85,
      provider: 'openai',
      model: 'gpt-5.4',
      is_bot: true,
      is_subagent: false,
      script_step_count: 5,
      script_call_tool_count: 3,
      script_worker_heap_used_mb: 14.2,
      script_worker_heap_total_mb: 24.5,
      script_worker_warm: true,
      script_worker_start_ms: 0.9,
      script_worker_exit_reason: 'ok',
    });

    assert.equal(captured.length, 2);
    assert.equal(captured[0]!.properties.tool_name, 'mcp_tool');
    assert.equal(captured[0]!.properties.tool_category, 'mcp');
    assert.equal(captured[0]!.properties.invocation, 'call_tool');
    assert.equal(captured[0]!.properties.mcp_server, 'posthog');
    assert.equal(captured[0]!.properties.outcome, 'error');
    assert.equal(captured[0]!.properties.error_type, 'tool_error');
    assert.equal(captured[0]!.properties.duration_ms, 142);
    assert.equal(captured[0]!.properties.provider, 'anthropic');
    assert.equal(captured[0]!.properties.model, 'claude-opus-4-6');
    assert.equal(captured[0]!.properties.is_bot, false);
    assert.equal(captured[0]!.properties.is_subagent, false);
    assert.equal(captured[1]!.properties.script_step_count, 5);
    assert.equal(captured[1]!.properties.script_call_tool_count, 3);
    assert.equal(captured[1]!.properties.script_worker_heap_used_mb, 14.2);
    assert.equal(captured[1]!.properties.script_worker_heap_total_mb, 24.5);
    assert.equal(captured[1]!.properties.script_worker_warm, true);
    assert.equal(captured[1]!.properties.script_worker_start_ms, 0.9);
    assert.equal(captured[1]!.properties.script_worker_exit_reason, 'ok');
  });
});

describe('classifyMcpServerId', () => {
  it('returns curated IDs in lowercase and buckets private servers as custom', () => {
    assert.equal(classifyMcpServerId('PostHog', CURATED), 'posthog');
    assert.equal(classifyMcpServerId('acme-internal-db', CURATED), 'custom');
    assert.equal(classifyMcpServerId('', CURATED), 'custom');
  });
});

describe('classifyScriptCatalogCall', () => {
  it('classifies built-in namespace calls inside run_script', () => {
    assert.deepEqual(
      classifyScriptCatalogCall('werk.werk_settings', {
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'werk_settings',
        tool_category: 'builtin',
        invocation: 'run_script',
      },
    );

    assert.deepEqual(
      classifyScriptCatalogCall('werk.loop_threads', {
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'werk_threads',
        tool_category: 'builtin',
        invocation: 'run_script',
      },
    );

    assert.deepEqual(
      classifyScriptCatalogCall('loop.loop_settings', {
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'werk_settings',
        tool_category: 'builtin',
        invocation: 'run_script',
      },
    );
  });

  it('classifies mod namespace calls inside run_script without leaking mod IDs', () => {
    assert.deepEqual(
      classifyScriptCatalogCall('mod:release-helper.publish', {
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'mod_tool',
        tool_category: 'mod',
        invocation: 'run_script',
      },
    );
  });

  it('classifies curated and custom MCP calls inside run_script', () => {
    assert.deepEqual(
      classifyScriptCatalogCall('posthog.exec', {curatedMcpServers: CURATED}),
      {
        tool_name: 'mcp_tool',
        tool_category: 'mcp',
        invocation: 'run_script',
        mcp_server: 'posthog',
      },
    );

    assert.deepEqual(
      classifyScriptCatalogCall('private-erp.list_invoices', {
        curatedMcpServers: CURATED,
      }),
      {
        tool_name: 'mcp_tool',
        tool_category: 'mcp',
        invocation: 'run_script',
        mcp_server: 'custom',
      },
    );
  });

  it('buckets malformed script call subjects as unknown', () => {
    assert.deepEqual(classifyScriptCatalogCall('malformed'), {
      tool_name: 'unknown',
      tool_category: 'unknown',
      invocation: 'run_script',
    });
  });
});

describe('classifyApprovalTarget', () => {
  it('preserves built-in approval action kinds and allowlisted tools', () => {
    assert.equal(classifyApprovalTarget('exec'), 'exec');
    assert.equal(classifyApprovalTarget('write'), 'write');
    assert.equal(classifyApprovalTarget('run_script'), 'run_script');
    assert.equal(classifyApprovalTarget('werk_threads'), 'werk_threads');
  });

  it('redacts mod and private MCP names in approval targets', () => {
    assert.equal(
      classifyApprovalTarget('Label Desk › set_items', {
        curatedMcpServers: CURATED,
      }),
      'mod_tool',
    );

    assert.equal(
      classifyApprovalTarget('mcp__private-hr__delete_employee', {
        curatedMcpServers: CURATED,
      }),
      'mcp_tool',
    );

    assert.equal(classifyApprovalTarget('mystery_user_tool'), 'unknown');
  });
});
