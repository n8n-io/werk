import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {BindingBackend, createHost, hostId} from '../src/index.ts';
import {testEnv} from './host-env.ts';

function journalFor(prompt: string, partialReply: string) {
  const events: CoreEvent[] = [
    {type: 'turn.started', seq: 1, sessionId: 's1', text: prompt},
    {type: 'assistant.delta', seq: 2, sessionId: 's1', text: partialReply},
  ];

  return [
    {
      pid: 999_999,
      events,
    },
  ];
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 3_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise(r => setTimeout(r, 25));
  }

  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('Interrupted turn recovery with active write leases (WERK-60)', () => {
  it('reclaims same-host stale leases at boot on single-writer hosts and immediately marks interrupted', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'werk-60-local-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'werk-60-repo-'));
    const shared = memoryStorage();
    const myHostId = hostId(dataDir);

    const storage = () => ({
      ...shared,
      workspace: new BindingBackend(shared.workspace, myHostId),
      close: async () => {},
    });

    // First run: create a thread, write a journal + unexpired same-host lease, then simulate SIGKILL
    // (skip dispose so the lease and journal remain behind).
    const host1 = await createHost({
      env: testEnv(dataDir),
      storage: storage(),
      loadCatalog: false,
    });

    const project = host1.context.store.createWorkspace({
      name: 'Crash Recovery',
      sources: [{kind: 'folder', path: repoDir}],
    });

    const thread = host1.context.store.createThread(
      project.id,
      'Interrupted Thread',
    );

    await host1.context.store.flush();

    for (const entry of journalFor(
      'run long migration',
      'Starting migration step 1...',
    )) {
      await shared.threadLog.appendJournal(thread.id, entry);
    }

    const leased = await shared.threadLog.acquireLease!(
      thread.id,
      myHostId,
      60_000,
    );

    assert.equal(leased, true);

    // Quick relaunch on the same single-writer host while the 60s lease is still unexpired.
    const host2 = await createHost({
      env: testEnv(dataDir),
      storage: storage(),
      loadCatalog: false,
    });

    try {
      // Stale lease owned by this host must be reclaimed immediately at boot.
      assert.equal(await shared.threadLog.leaseOwner!(thread.id), null);

      // Thread must be marked interrupted immediately at boot.
      assert.equal(host2.context.store.thread(thread.id)?.interrupted, true);

      // Opening the thread must recover the journal entries and clear the journal.
      const tail = await host2.context.threads.eventTail(thread.id, 100);

      assert.ok(
        tail.events.some(
          e => e.type === 'turn.finished' && e.status === 'interrupted',
        ),
        'expected recovered interrupted turn.finished event',
      );

      assert.equal((await shared.threadLog.journal(thread.id)).length, 0);
    } finally {
      await host2.dispose();
      await host1.dispose();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(repoDir, {recursive: true, force: true});
    }
  });

  it('does not reclaim leases at boot when sharedWriter is true (multi-instance cloud safety)', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'werk-60-cloud-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'werk-60-cloud-repo-'));
    const shared = memoryStorage();
    const sharedHostId = hostId(dataDir);

    // Wrap threadLog with sharedWriter: true (as apps/server account-hosts.ts does).
    const sharedLog = Object.create(shared.threadLog, {
      sharedWriter: {value: true, enumerable: true},
    });

    const storage = () => ({
      ...shared,
      threadLog: sharedLog,
      workspace: new BindingBackend(shared.workspace, sharedHostId),
      close: async () => {},
    });

    const inst1 = await createHost({
      env: testEnv(dataDir),
      storage: storage(),
      loadCatalog: false,
    });

    const project = inst1.context.store.createWorkspace({
      name: 'Cloud Workspace',
      sources: [{kind: 'folder', path: repoDir}],
    });

    const thread = inst1.context.store.createThread(
      project.id,
      'Live Cloud Turn',
    );

    await inst1.context.store.flush();

    for (const entry of journalFor(
      'cloud task',
      'Working on cloud instance 1...',
    )) {
      await shared.threadLog.appendJournal(thread.id, entry);
    }

    await shared.threadLog.acquireLease!(thread.id, sharedHostId, 60_000);

    // Instance 2 boots with sharedWriter: true while instance 1 still holds the active lease.
    const inst2 = await createHost({
      env: testEnv(dataDir),
      storage: storage(),
      loadCatalog: false,
    });

    try {
      // Must NOT reclaim instance 1's active lease or mark the live turn interrupted.
      assert.equal(await shared.threadLog.leaseOwner!(thread.id), sharedHostId);
      assert.equal(
        Boolean(inst2.context.store.thread(thread.id)?.interrupted),
        false,
      );

      assert.equal((await shared.threadLog.journal(thread.id)).length, 1);
    } finally {
      await inst2.dispose();
      await inst1.dispose();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(repoDir, {recursive: true, force: true});
    }
  });

  it('skips foreign-leased journal at boot, does not poison ThreadRegistry.live, and recovers after lease expiry', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'werk-60-foreign-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'werk-60-foreign-b-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'werk-60-foreign-repo-'));
    const shared = memoryStorage();

    const storageFor = (dir: string) => ({
      ...shared,
      workspace: new BindingBackend(shared.workspace, hostId(dir)),
      close: async () => {},
    });

    // Host A creates a thread and leaves an unrecovered journal + short foreign lease (250ms).
    const hostA = await createHost({
      env: testEnv(dirA),
      storage: storageFor(dirA),
      loadCatalog: false,
    });

    const project = hostA.context.store.createWorkspace({
      name: 'Foreign Lease Demo',
      sources: [{kind: 'folder', path: repoDir}],
    });

    const thread = hostA.context.store.createThread(
      project.id,
      'Foreign Turn Thread',
    );

    // Host B owns the thread; Host A holds an active foreign write lease over its journal.
    hostA.context.store.updateThread(thread.id, {
      owner: {hostId: hostId(dirB), since: Date.now()},
    });

    await hostA.context.store.flush();

    for (const entry of journalFor(
      'build release',
      'Running step 2 on Host A...',
    )) {
      await shared.threadLog.appendJournal(thread.id, entry);
    }

    const leased = await shared.threadLog.acquireLease!(
      thread.id,
      hostId(dirA),
      900,
    );

    assert.equal(leased, true);

    // Host B boots while Host A's foreign lease is still active.
    const hostB = await createHost({
      env: testEnv(dirB),
      storage: storageFor(dirB),
      loadCatalog: false,
    });

    try {
      let notifiedThreadId: string | null = null;
      hostB.context.store.onLeasedJournalRecovered(id => {
        notifiedThreadId = id;
      });

      // At boot, Host B must respect the foreign lease: not interrupted yet, journal untouched.
      assert.equal(
        Boolean(hostB.context.store.thread(thread.id)?.interrupted),
        false,
      );

      assert.equal((await shared.threadLog.journal(thread.id)).length, 1);

      // Opening the thread on Host B while Host A's lease is active must NOT recover or poison cache.
      const beforeExpiry = await hostB.context.threads.eventTail(
        thread.id,
        100,
      );

      assert.equal(beforeExpiry.events.length, 0);
      assert.equal((await shared.threadLog.journal(thread.id)).length, 1);

      // Wait for Host A's 250ms lease to expire and Host B's lease-expiry watcher to fire.
      await waitFor(
        () =>
          hostB.context.store.thread(thread.id)?.interrupted === true &&
          notifiedThreadId === thread.id,
        3_000,
      );

      assert.equal(hostB.context.store.thread(thread.id)?.interrupted, true);

      // Reopening the thread after lease expiry must NOT hit a poisoned cache; it must recover the journal.
      const afterExpiry = await hostB.context.threads.eventTail(thread.id, 100);

      assert.ok(
        afterExpiry.events.some(
          e => e.type === 'turn.finished' && e.status === 'interrupted',
        ),
        'expected recovered interrupted turn after foreign lease expired',
      );

      assert.equal((await shared.threadLog.journal(thread.id)).length, 0);
    } finally {
      await hostB.dispose();
      await hostA.dispose();
      rmSync(dirA, {recursive: true, force: true});
      rmSync(dirB, {recursive: true, force: true});
      rmSync(repoDir, {recursive: true, force: true});
    }
  });

  it('reopening after foreign lease expiry recovers even without relying on the background watcher', async () => {
    const dirA = mkdtempSync(join(tmpdir(), 'werk-60-cache-a-'));
    const dirB = mkdtempSync(join(tmpdir(), 'werk-60-cache-b-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'werk-60-cache-repo-'));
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

    const project = hostA.context.store.createWorkspace({
      name: 'Cache Poison Demo',
      sources: [{kind: 'folder', path: repoDir}],
    });

    const thread = hostA.context.store.createThread(
      project.id,
      'Cache Poison Thread',
    );

    // Host B owns the thread; Host A holds an active foreign write lease over its journal.
    hostA.context.store.updateThread(thread.id, {
      owner: {hostId: hostId(dirB), since: Date.now()},
    });

    await hostA.context.store.flush();

    const hostB = await createHost({
      env: testEnv(dirB),
      storage: storageFor(dirB),
      loadCatalog: false,
    });

    try {
      // Host A starts a turn AFTER Host B booted, writes a journal, holds a 60s lease.
      for (const entry of journalFor('late turn', 'Partial output...')) {
        await shared.threadLog.appendJournal(thread.id, entry);
      }

      await shared.threadLog.acquireLease!(thread.id, hostId(dirA), 60_000);

      // Host B opens the thread while leased -> cached with deferredRecovery: true.
      const whileLeased = await hostB.context.threads.eventTail(thread.id, 100);
      assert.equal(whileLeased.events.length, 0);

      // Lease is released (without changing thread_logs.version!).
      await shared.threadLog.releaseLease!(thread.id, hostId(dirA));

      // Host B immediately reopens the thread (before any watcher timer fires).
      // Because deferredRecovery is set, it must NOT serve the stale cached entry.
      const afterRelease = await hostB.context.threads.eventTail(
        thread.id,
        100,
      );

      assert.ok(
        afterRelease.events.some(
          e => e.type === 'turn.finished' && e.status === 'interrupted',
        ),
        'expected immediate recovery when reopening after lease release despite unchanged thread version',
      );
    } finally {
      await hostB.dispose();
      await hostA.dispose();
      rmSync(dirA, {recursive: true, force: true});
      rmSync(dirB, {recursive: true, force: true});
      rmSync(repoDir, {recursive: true, force: true});
    }
  });
});
