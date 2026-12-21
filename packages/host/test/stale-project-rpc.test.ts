import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

import {createHost} from '../src/index.ts';
import {testEnv} from './host-env.ts';

test('stale project focus-burst RPCs reject without reporting telemetry errors', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'loop-stale-project-rpc-'));
  const projectDir = join(dataDir, 'project');
  mkdirSync(projectDir);

  const host = await createHost({env: testEnv(dataDir), loadCatalog: false});
  const captured: Array<{err: unknown; method?: unknown}> = [];
  const origCapture = host.context.telemetry.captureError.bind(
    host.context.telemetry,
  );

  host.context.telemetry.captureError = (err, context, opts) => {
    captured.push({err, method: context?.method});
    origCapture(err, context, opts);
  };

  try {
    const dispatcher = host.dispatcher(() => ({}) as never);

    // Create and then delete a project so the id is stale (as happens across windows or sync).
    await dispatcher.call('createProject', [
      {name: 'demo', sources: [{kind: 'folder', path: projectDir}]},
    ]);

    const workspace = (await dispatcher.call('getWorkspace', [])) as {
      projects: Array<{id: string; name: string}>;
    };

    const created = workspace.projects.find(p => p.name === 'demo');
    assert.ok(created);

    await dispatcher.call('deleteProject', [created.id]);

    const stalePlace = {projectId: created.id, worktreeId: null};
    const burst: Array<[string, unknown[]]> = [
      ['getWorktreeStatus', [created.id, 'local']],
      ['getConflicts', [stalePlace]],
      ['skills', [{projectId: created.id}]],
      ['getBranchLog', [stalePlace]],
      ['getStagedChanges', [stalePlace, []]],
      ['getUnstagedChanges', [stalePlace, []]],
    ];

    const results = await Promise.allSettled(
      burst.map(([method, args]) => dispatcher.call(method, args)),
    );

    for (const [i, res] of results.entries()) {
      assert.equal(
        res.status,
        'rejected',
        `expected ${burst[i]?.[0]} to reject for deleted project`,
      );

      assert.match(String(res.reason), /Project not found/);
    }

    assert.deepEqual(
      captured.map(c => c.method),
      [],
      `expected no telemetry reports for stale-project RPCs, got: ${captured.map(c => String(c.method)).join(', ')}`,
    );

    // Unexpected errors from RPC handlers must still be reported to telemetry.
    const unexpectedDispatcher = host.dispatcher(
      () =>
        ({
          pickFolders: () => {
            throw new Error('unexpected boom');
          },
        }) as never,
    );

    await assert.rejects(
      unexpectedDispatcher.call('pickFolders', []),
      /unexpected boom/,
    );

    assert.deepEqual(
      captured.map(c => c.method),
      ['pickFolders'],
    );
  } finally {
    await host.dispose(100);
  }
});
