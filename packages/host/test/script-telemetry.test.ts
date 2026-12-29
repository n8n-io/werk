import assert from 'node:assert/strict';
import {test} from 'node:test';

import {scriptProperties, TurnMetrics} from '../src/threads/script-telemetry';

test('wait time is the union of pending approvals, including cancellation', () => {
  const metrics = new TurnMetrics('python');
  metrics.approvalRequested('a', 110);
  metrics.approvalRequested('b', 120);
  metrics.approvalResolved('a', 130);
  metrics.approvalResolved('b', 140);
  metrics.approvalResolved('b', 145);
  metrics.approvalRequested('c', 170);
  const summary = metrics.summary(100, 100);
  assert.equal(summary.approval_wait_ms, 60);
  assert.equal(summary.active_duration_ms, 40);
  assert.equal(summary.first_tool_ms, undefined);
  assert.equal(summary.script_runtime_selected, 'python');
  assert.equal(summary.python_calls, 0);
});

test('foreground metrics distinguish script failures and deadlines without leaking targets', () => {
  const metrics = new TurnMetrics('python');
  metrics.toolStarted(110);
  metrics.toolStarted(150);
  const legacy = {
    stepCount: 1,
    catalogCalls: [{target: 'private', status: 'ok' as const}],
  };

  assert.deepEqual(scriptProperties(legacy), {});
  const python = {
    ...legacy,
    runtime: 'python' as const,
    readCount: 2,
    coldStart: false,
  };

  assert.doesNotMatch(JSON.stringify(scriptProperties(python)), /private/);
  metrics.script(python, true);
  metrics.script(
    {...legacy, runtime: 'javascript', deadlineExceeded: true},
    false,
  );

  const summary = metrics.summary(100, 100);
  assert.equal(summary.first_tool_ms, 10);
  assert.equal(summary.python_calls, 1);
  assert.equal(summary.javascript_calls, 1);
  assert.equal(summary.script_error_count, 1);
  assert.equal(summary.script_deadline_count, 1);
  assert.equal(summary.script_lookup_count, 2);
});
