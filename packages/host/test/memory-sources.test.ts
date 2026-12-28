import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent, MemoryEntry, MemoryScope} from '@n8n-werk/protocol';

import {judge} from '../src/memory-watch/index.ts';
import {plan} from '../src/memory-watch/policy.ts';
import {eventsTranscript, toolSource} from '../src/memory-watch/transcript.ts';
import type {GuardContext} from '../src/memory-watch/types.ts';

const repo: MemoryScope = {kind: 'repo', remote: 'github.com/acme/api'};
const scopes = {project: repo, alsoRead: []};

const ctx = (
  over: Partial<GuardContext['candidate']> = {},
  label?: GuardContext['label'],
): GuardContext => ({
  candidate: {
    source: 'agent',
    workspaceId: 'p1',
    threadId: 't1',
    scope: 'workspace',
    text: 'Hex input cells cannot be edited through the API',
    confidence: 'observed',
    reason: 'test',
    ...over,
  },
  text: 'Hex input cells cannot be edited through the API',
  mode: 'on',
  memoryOn: true,
  entries: [],
  pending: [],
  ledger: {
    threadCount: () => 0,
    dayCount: () => 0,
    agentDayCount: () => 0,
    feedback: () => ({approved: 0, rejected: 0}),
    rejected: () => false,
  },
  secrets: [],
  ...(label && {label}),
});

test('tool calls say where they read from', () => {
  assert.equal(
    toolSource('call_tool', {namespace: 'hex', tool: 'get_cell'}),
    'mcp:hex/get_cell',
  );

  assert.equal(toolSource('linear__list_issues', {}), 'mcp:linear/list_issues');
  assert.equal(toolSource('read_file', {path: 'src/a.ts'}), 'file:src/a.ts');
  assert.equal(
    toolSource('web_fetch', {url: 'https://x.dev'}),
    'web:https://x.dev',
  );

  assert.equal(toolSource('search', {pattern: 'x'}), undefined);
  assert.equal(
    toolSource('run_script', {title: 'Read config'}, [
      {tool: 'read_file', subject: 'package.json', status: 'ok'},
    ]),
    'file:package.json',
  );

  assert.equal(
    toolSource('run_script', {title: 'Run tests'}, [
      {tool: 'run_command', subject: 'pnpm test', status: 'ok'},
    ]),
    'command:pnpm test',
  );

  assert.equal(
    toolSource('run_script', {title: 'Denied then read'}, [
      {tool: 'run_command', subject: 'rm -rf /', status: 'denied'},
      {tool: 'read_file', subject: 'src/b.ts', status: 'ok'},
    ]),
    'file:src/b.ts',
  );
});

test('the transcript keeps turns, tool input, output and source', () => {
  const base = {threadId: 't1', at: 0} as const;
  const events = [
    {...base, type: 'turn.started', text: 'check the cell'},
    {...base, type: 'tool.started', callId: 'c1', tool: 'call_tool'},
    {
      ...base,
      type: 'tool.started',
      callId: 'c1',
      tool: 'call_tool',
      input: {namespace: 'hex', tool: 'get_cell'},
    },
    {
      ...base,
      type: 'tool.finished',
      callId: 'c1',
      ok: true,
      summary: 'short',
      output: 'the full cell source',
    },
  ] as unknown as CoreEvent[];

  const t = eventsTranscript(events);

  assert.match(t, /\[turn 1\] User: check the cell/);
  assert.match(t, /\[from mcp:hex\/get_cell\]/);
  assert.match(t, /the full cell source/);

  const scriptEvents = [
    {...base, type: 'turn.started', text: 'read package.json'},
    {
      ...base,
      type: 'tool.started',
      callId: 'c2',
      tool: 'run_script',
      input: {
        title: 'Read package.json',
        code: 'return fs.read("package.json")',
      },
    },
    {
      ...base,
      type: 'tool.finished',
      callId: 'c2',
      ok: true,
      summary: 'ok',
      output: '{"name":"app"}',
      scriptSteps: [{tool: 'read_file', subject: 'package.json', status: 'ok'}],
    },
  ] as unknown as CoreEvent[];

  assert.match(eventsTranscript(scriptEvents), /\[from file:package\.json\]/);
});

test('a fact about an outside system goes to its shared memory, with its source', () => {
  const p = plan({
    ctx: ctx(
      {from: 'mcp:hex/get_cell', turn: 3},
      {kind: 'gotcha', about: 'system', system: 'hex', why: 'x'},
    ),
    scopes,
    rules: [],
    agentSavesFreely: true,
  });

  assert.equal(p.kind, 'propose');
  if (p.kind !== 'propose' || p.change.kind !== 'add') return;
  assert.deepEqual(p.scope, {kind: 'system', name: 'hex'});
  assert.equal(p.change.fields.evidence?.from, 'mcp:hex/get_cell');
  assert.equal(p.change.fields.evidence?.turn, 3);
  assert.equal(p.autoSave, true);
});

test("text from a tool never saves to the user's own memory without them", () => {
  const p = plan({
    ctx: ctx(
      {scope: 'user', from: 'web:https://x.dev'},
      {kind: 'preference', about: 'user', why: 'x'},
    ),
    scopes,
    rules: [],
    agentSavesFreely: true,
  });

  assert.equal(p.kind === 'propose' && p.autoSave, false);
});

test('cleanup moves an entry about a system into its shared memory', () => {
  const e = {
    id: 'e1',
    text: 'Hex input cells cannot be edited through the API',
    topic: 'general',
    scope: repo,
    confidence: 'observed',
    status: 'active',
  } as MemoryEntry;

  const v = judge(
    e,
    {kind: 'gotcha', about: 'system', system: 'hex', why: 'x'},
    new Set(),
    repo,
  );

  assert.ok(v);
  assert.deepEqual(v.changes[0]!.scope, {kind: 'system', name: 'hex'});
  assert.equal(v.changes[1]!.change.kind, 'remove');
  // A shared entry checked from one project isn't pulled into it or dropped as "elsewhere".
  const shared = {...e, scope: {kind: 'system', name: 'hex'}} as MemoryEntry;
  assert.equal(
    judge(
      shared,
      {kind: 'gotcha', about: 'workspace', why: 'x'},
      new Set(),
      repo,
    ),
    undefined,
  );

  assert.equal(
    judge(
      shared,
      {kind: 'gotcha', about: 'elsewhere', why: 'x'},
      new Set(),
      repo,
    ),
    undefined,
  );

  assert.equal(
    judge(
      shared,
      {kind: 'secret', about: 'system', system: 'hex', why: 'x'},
      new Set(),
      repo,
    )?.changes[0]!.change.kind,
    'remove',
  );

  // Already there: left alone.
  assert.equal(
    judge(
      {...e, scope: {kind: 'system', name: 'hex'}},
      {kind: 'gotcha', about: 'system', system: 'hex', why: 'x'},
      new Set(),
      repo,
    ),
    undefined,
  );
});
