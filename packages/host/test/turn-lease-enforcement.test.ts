import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {BindingBackend, createHost, hostId} from '../src/index.ts';
import {testEnv} from './host-env.ts';

describe('Multi-host turn lease enforcement', () => {
  it('blocks a second host from starting a turn while another host holds the thread lease, then allows it after release', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'loop-lease-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'loop-lease-b-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'loop-lease-repo-'));
    const shared = memoryStorage();

    const storageFor = (dir: string) => ({
      ...shared,
      workspace: new BindingBackend(shared.workspace, hostId(dir)),
      close: async () => {},
    });

    const hostA = await createHost({
      env: testEnv(dirA),
      storage: storageFor(dirA),
      loadCatalog: false,
    });

    const hostB = await createHost({
      env: testEnv(dirB),
      storage: storageFor(dirB),
      loadCatalog: false,
    });

    try {
      const project = hostA.context.store.createWorkspace({
        name: 'Lease Demo',
        sources: [{kind: 'folder', path: repoDir}],
      });

      const thread = hostA.context.store.createThread(
        project.id,
        'Lease Thread',
      );

      await hostA.context.store.flush();
      await hostB.context.syncFromDisk();

      // Host A holds an active turn lease on the thread.
      const acquired = await hostA.context.store.acquireThreadLease(
        thread.id,
        45_000,
      );

      assert.equal(acquired, true);

      // Host B must be blocked from starting a concurrent turn on the same thread.
      await assert.rejects(
        hostB.context.startTurn(thread.id, {
          text: 'concurrent prompt from phone',
          attachments: [],
        }),
        /running on another device/i,
      );

      // Once Host A releases its lease, Host B acquires the lease; if session resolution fails (no local folder
      // bound on Host B yet), the lease must still be cleanly released so it never leaks.
      await hostA.context.store.releaseThreadLease(thread.id);

      await assert.rejects(
        hostB.context.startTurn(thread.id, {
          text: 'handoff prompt before folder link',
          attachments: [],
        }),
        /no local folder linked/i,
      );

      assert.equal(
        (await shared.threadLog.leaseOwner?.(thread.id)) ?? null,
        null,
        'lease must be released when session resolution fails',
      );

      // Now link the folder on Host B: startTurn gets past the lease check and folder check,
      // fails only on unconfigured model, and cleanly releases the lease on exit.
      hostB.context.store.updateWorkspace(project.id, {
        name: 'Lease Demo',
        sources: [{kind: 'folder', path: repoDir}],
      });

      await assert.rejects(
        hostB.context.startTurn(thread.id, {
          text: 'handoff prompt from phone',
          attachments: [],
        }),
        /No models are enabled/i,
      );

      const ownerAfter = await shared.threadLog.leaseOwner?.(thread.id);
      assert.equal(
        ownerAfter ?? null,
        null,
        'lease should be released after turn fails to start',
      );
    } finally {
      await hostA.dispose();
      await hostB.dispose();
      rmSync(dirA, {recursive: true, force: true});
      rmSync(dirB, {recursive: true, force: true});
      rmSync(repoDir, {recursive: true, force: true});
    }
  });
});
