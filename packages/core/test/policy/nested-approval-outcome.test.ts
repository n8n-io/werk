import assert from 'node:assert/strict';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {CoreEventInput} from '@n8n-werk/protocol';
import {LocalSandbox} from '@n8n-werk/sandbox';
import {z} from 'zod';

import {toolFromDef} from '../../src/control/capabilities/tools/define-tool.ts';
import {runScriptTool} from '../../src/control/capabilities/tools/run-script.ts';
import type {ToolNamespace} from '../../src/control/capabilities/tools/tool-catalog.ts';
import {ApprovalFlow} from '../../src/control/policy/approval-flow.ts';

const tempDir = (name: string) =>
  realpathSync(mkdtempSync(path.join(tmpdir(), name)));

const worktreeAction = {
  kind: 'app' as const,
  proposal: {
    domain: 'worktree' as const,
    action: 'create' as const,
    branch: 'feat/script-mode-improvements',
    base: 'origin/main',
    from: 'main',
    to: 'feat/script-mode-improvements',
    changes: [],
    carry: false,
  },
};

function makeFakeWorktreeNamespace(
  outcomes: Array<{ok: boolean; summary: string}>,
): ToolNamespace {
  let attempt = 0;

  const tool = toolFromDef({
    description: 'Fake worktree tool',
    readOnly: false,
    schema: z.object({action: z.string(), branch: z.string()}),
    approval: async (_input, ctx) => ({
      decision: ctx.policy === 'yolo' ? ('allow' as const) : ('ask' as const),
      action: worktreeAction,
    }),
    async run() {
      const next = outcomes[Math.min(attempt++, outcomes.length - 1)]!;

      return {
        ok: next.ok,
        summary: next.summary,
        output: next.summary,
      };
    },
  });

  return {
    name: 'werk',
    summary: 'Werk tools',
    tools: {werk_worktree: tool},
  };
}

test('run_script emits unique approval.granted + approval.finished for each nested app-tool retry under yolo policy', async () => {
  const dir = tempDir('werk-nested-outcome-yolo-');

  try {
    const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
    const events: CoreEventInput[] = [];
    const flow = new ApprovalFlow({
      opts: {sandbox, policy: 'yolo'},
      emit: e => events.push(e),
      signal: () => undefined,
    });

    const script = runScriptTool({
      namespaces: [
        makeFakeWorktreeNamespace([
          {
            ok: false,
            summary:
              'Another worktree operation on this project is still running.',
          },
          {
            ok: false,
            summary:
              'Another worktree operation on this project is still running.',
          },
          {ok: true, summary: 'Moved to feat/script-mode-improvements'},
        ]),
      ],
    });

    const res = await script.run(
      {
        title: 'Retry move to worktree',
        code: `
          const results = [];
          for (let i = 0; i < 3; i++) {
            try {
              const out = await call('werk', 'werk_worktree', {action: 'create', branch: 'feat/script-mode-improvements'});
              results.push({ok: true, out});
            } catch (err) {
              results.push({ok: false, err: err.message});
            }
          }
          return results;
        `,
      },
      {
        sandbox,
        callId: 'script-call-1',
        signal: new AbortController().signal,
        onOutput: () => {},
        authorizeTool: (def, input, toolName, opts) =>
          flow.authorize(
            def,
            input,
            {
              sessionId: 'sess-1',
              callId: 'script-call-1',
              toolName,
              input,
              signal: opts?.signal ?? new AbortController().signal,
            },
            true,
            opts?.onWait,
          ),
      },
    );

    // Outer script caught errors and succeeded.
    assert.equal(res.ok, true, res.output);

    const granted = events.filter(
      (e): e is Extract<CoreEventInput, {type: 'approval.granted'}> =>
        e.type === 'approval.granted',
    );

    const finished = events.filter(
      (e): e is Extract<CoreEventInput, {type: 'approval.finished'}> =>
        e.type === 'approval.finished',
    );

    assert.equal(granted.length, 3);
    assert.equal(finished.length, 3);

    // Every granted event has nested: true and a unique requestId.
    const ids = granted.map(g => g.requestId);
    assert.equal(new Set(ids).size, 3);
    assert.ok(
      granted.every(g => g.nested === true && g.callId === 'script-call-1'),
    );

    // Finished events match each granted requestId in order with exact ok/summary.
    assert.deepEqual(
      finished.map(f => ({
        requestId: f.requestId,
        ok: f.ok,
        summary: f.summary,
      })),
      [
        {
          requestId: ids[0],
          ok: false,
          summary:
            'Another worktree operation on this project is still running.',
        },
        {
          requestId: ids[1],
          ok: false,
          summary:
            'Another worktree operation on this project is still running.',
        },
        {
          requestId: ids[2],
          ok: true,
          summary: 'Moved to feat/script-mode-improvements',
        },
      ],
    );
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('run_script emits nested approval.request + approval.finished when interactively approved nested tool fails', async () => {
  const dir = tempDir('werk-nested-outcome-ask-');

  try {
    const sandbox = new LocalSandbox({root: dir, isolation: 'none'});
    const events: CoreEventInput[] = [];
    const flow = new ApprovalFlow({
      opts: {sandbox, policy: 'ask'},
      emit: e => {
        events.push(e);

        if (e.type === 'approval.request') {
          queueMicrotask(() => flow.respond(e.requestId, {approved: true}));
        }
      },
      signal: () => undefined,
    });

    const script = runScriptTool({
      namespaces: [
        makeFakeWorktreeNamespace([{ok: false, summary: 'Project lock held'}]),
      ],
    });

    const res = await script.run(
      {
        title: 'Try move',
        code: `
          try {
            await call('werk', 'werk_worktree', {action: 'create', branch: 'feat/script-mode-improvements'});
          } catch (e) {
            return {caught: e.message};
          }
        `,
      },
      {
        sandbox,
        callId: 'script-call-2',
        signal: new AbortController().signal,
        onOutput: () => {},
        authorizeTool: (def, input, toolName, opts) =>
          flow.authorize(
            def,
            input,
            {
              sessionId: 'sess-2',
              callId: 'script-call-2',
              toolName,
              input,
              signal: opts?.signal ?? new AbortController().signal,
            },
            true,
            opts?.onWait,
          ),
      },
    );

    assert.equal(res.ok, true, res.output);

    const req = events.find(
      (e): e is Extract<CoreEventInput, {type: 'approval.request'}> =>
        e.type === 'approval.request',
    );

    const fin = events.find(
      (e): e is Extract<CoreEventInput, {type: 'approval.finished'}> =>
        e.type === 'approval.finished',
    );

    assert.ok(req);
    assert.equal(req.nested, true);
    assert.ok(fin);
    assert.equal(fin.requestId, req.requestId);
    assert.equal(fin.ok, false);
    assert.equal(fin.summary, 'Project lock held');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});
