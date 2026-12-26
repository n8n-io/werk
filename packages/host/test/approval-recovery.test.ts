import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {describe, it} from 'node:test';

import type {Checkpoint} from '@n8n-werk/core';
import type {CoreEvent} from '@n8n-werk/protocol';

import {memoryStorage} from '../src/data/memory-storage.ts';
import {createHost} from '../src/index.ts';
import {
  type JournalEntry,
  recoverThread,
} from '../src/threads/thread-recovery.ts';
import {testEnv} from './host-env.ts';

function toolCallCheckpoint(callId: string): Checkpoint {
  return {
    at: 0,
    messages: [
      {role: 'user', content: 'run the migration'},
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: callId,
            toolName: 'run_command',
            input: {command: 'echo append >> data.log'},
          },
        ],
      },
    ],
    pending: [],
  };
}

function recoveredToolText(
  recovered: ReturnType<typeof recoverThread>,
  callId: string,
): string {
  const toolMsg = recovered.history.find(m => m.role === 'tool');
  assert.ok(toolMsg && Array.isArray(toolMsg.content));
  const part = toolMsg.content.find(
    p => p.type === 'tool-result' && p.toolCallId === callId,
  );

  assert.ok(part && part.type === 'tool-result');
  const out = part.output as {type: string; value?: string};

  return out.value ?? '';
}

describe('Approval resolution journaling and crash recovery', () => {
  it('marks a call as not-run when the app crashes before approval, and interrupted once approval.resolved is journaled', () => {
    const callId = 'call-123';
    const requestEvent: CoreEvent = {
      type: 'approval.request',
      sessionId: 's1',
      seq: 2,
      requestId: 'req-1',
      callId,
      action: {kind: 'exec', command: 'echo append >> data.log'},
    };

    const resolvedEvent: CoreEvent = {
      type: 'approval.resolved',
      sessionId: 's1',
      seq: 3,
      requestId: 'req-1',
      approved: true,
    };

    const baseJournal: JournalEntry[] = [
      {
        checkpoint: toolCallCheckpoint(callId),
        events: [
          {
            type: 'turn.started',
            sessionId: 's1',
            seq: 1,
            text: 'run the migration',
          },
          requestEvent,
        ],
      },
    ];

    const crashedWhileWaiting = recoverThread(
      {history: [], events: []},
      baseJournal,
    );

    assert.match(recoveredToolText(crashedWhileWaiting, callId), /^Not run:/);

    const crashedAfterApproved = recoverThread({history: [], events: []}, [
      ...baseJournal,
      {events: [resolvedEvent]},
    ]);

    assert.match(
      recoveredToolText(crashedAfterApproved, callId),
      /^Interrupted:/,
    );
  });

  it('journals approval.resolved and awaits the journal write before resolving flushJournal', async () => {
    const dataDir = mkdtempSync(join(tmpdir(), 'werk-approval-recovery-'));
    const repoDir = mkdtempSync(join(tmpdir(), 'werk-approval-repo-'));
    const base = memoryStorage();

    let releaseResolvedWrite: (() => void) | undefined;
    let resolvedWriteStarted = false;
    let resolvedWriteCompleted = false;

    const origAppendJournal = base.threadLog.appendJournal.bind(base.threadLog);

    base.threadLog.appendJournal = async (id: string, entry: JournalEntry) => {
      const hasResolved = entry.events.some(
        e => e.type === 'approval.resolved',
      );

      if (hasResolved) {
        resolvedWriteStarted = true;
        await new Promise<void>(resolve => {
          releaseResolvedWrite = resolve;
        });

        await origAppendJournal(id, entry);
        resolvedWriteCompleted = true;

        return;
      }

      await origAppendJournal(id, entry);
    };

    const storage = base;

    const host = await createHost({
      env: testEnv(dataDir),
      storage,
      loadCatalog: false,
    });

    try {
      const project = host.context.store.createProject({
        name: 'Approval Recovery',
        sources: [{kind: 'folder', path: repoDir}],
      });

      const thread = host.context.store.createThread(
        project.id,
        'Approved Command Crash',
      );

      await host.context.store.flush();

      // Load thread into ThreadRegistry's live map.
      await host.context.threads.events(thread.id);

      const registry = host.context.threads as unknown as {
        onSessionEvent(id: string, event: CoreEvent): void;
        journal(id: string, checkpoint?: Checkpoint): void;
        flushJournal(id: string): Promise<void>;
      };

      const callId = 'call-approved-cmd';
      registry.onSessionEvent(thread.id, {
        type: 'turn.started',
        sessionId: thread.id,
        seq: 1,
        text: 'run the migration',
      });

      registry.journal(thread.id, toolCallCheckpoint(callId));
      registry.onSessionEvent(thread.id, {
        type: 'approval.request',
        sessionId: thread.id,
        seq: 2,
        requestId: 'req-42',
        callId,
        action: {kind: 'exec', command: 'echo append >> data.log'},
      });

      // Wait for the approval.request journal write to land first.
      await new Promise(resolve => setTimeout(resolve, 25));

      // Now simulate approval.resolved arriving and Session awaiting onApprovalResolved().
      registry.onSessionEvent(thread.id, {
        type: 'approval.resolved',
        sessionId: thread.id,
        seq: 3,
        requestId: 'req-42',
        approved: true,
      });

      let flushSettled = false;
      const flushPromise = registry.flushJournal(thread.id).then(() => {
        flushSettled = true;
      });

      await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(resolvedWriteStarted, true);
      assert.equal(resolvedWriteCompleted, false);
      assert.equal(flushSettled, false);

      // Complete the journal write; only now should flushJournal settle.
      releaseResolvedWrite?.();
      await flushPromise;
      assert.equal(resolvedWriteCompleted, true);
      assert.equal(flushSettled, true);

      // Simulate a crash right after the approved command starts (no tool.finished yet).
      const journal = await base.threadLog.journal(thread.id);
      const recovered = recoverThread({history: [], events: []}, journal);
      assert.equal(recovered.recovered, true);
      assert.match(recoveredToolText(recovered, callId), /^Interrupted:/);
    } finally {
      await host.dispose();
      rmSync(dataDir, {recursive: true, force: true});
      rmSync(repoDir, {recursive: true, force: true});
    }
  });
});
