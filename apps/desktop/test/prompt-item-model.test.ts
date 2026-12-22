import assert from 'node:assert/strict';
import {test} from 'node:test';

import {
  friendlyToolLabel,
  stripMarkdownInline,
  toolCallSubjectText,
  unwrapToolOutput,
} from '../src/renderer/src/features/context-meter/prompt-item-model.ts';

test('friendlyToolLabel maps known tools and capitalizes unknown ones', () => {
  assert.equal(friendlyToolLabel('run_script'), 'Step');
  assert.equal(friendlyToolLabel('read_file'), 'Read');
  assert.equal(friendlyToolLabel('show_page'), 'Page');
  assert.equal(friendlyToolLabel('custom_mcp_tool'), 'Custom mcp tool');
});

test('toolCallSubjectText extracts human-readable subjects', () => {
  assert.equal(
    toolCallSubjectText('run_script', {title: 'Run typecheck and tests'}),
    'Run typecheck and tests',
  );

  assert.equal(
    toolCallSubjectText('call_tool', {namespace: 'linear', tool: 'ListIssues'}),
    'linear · ListIssues',
  );

  assert.equal(
    toolCallSubjectText('run_command', {command: 'pnpm test\necho done'}),
    'pnpm test',
  );

  assert.equal(
    toolCallSubjectText('read_file', {path: 'apps/desktop/src/index.ts'}),
    'apps/desktop/src/index.ts',
  );

  assert.equal(toolCallSubjectText('unknown_tool', null), 'unknown_tool');
});

test('stripMarkdownInline removes heading hashes and bold markers', () => {
  assert.equal(
    stripMarkdownInline('## **System prompt** __header__'),
    'System prompt header',
  );
});

test('unwrapToolOutput unwraps AI SDK text/json envelopes and stringifies objects', () => {
  assert.equal(unwrapToolOutput({type: 'text', value: 'hello'}), 'hello');
  assert.equal(
    unwrapToolOutput({type: 'json', value: {ok: true}}),
    JSON.stringify({ok: true}, null, 2),
  );

  assert.equal(unwrapToolOutput('plain'), 'plain');
});
