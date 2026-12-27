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

function toolCallCheckpoint(
  callId: string,
  toolName = 'run_command',
): Checkpoint {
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
            toolName,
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

  it('marks a multi-step call as interrupted if an earlier approval ran or output was produced before a later pending approval', () => {
    const callId = 'script-call-1';

    // Case A: req-1 was approved and ran, then req-2 was still awaiting approval at crash time.
    const multiApprovalRecovered = recoverThread({history: [], events: []}, [
      {
        checkpoint: toolCallCheckpoint(callId, 'run_script'),
        events: [
          {type: 'turn.started', sessionId: 's1', seq: 1, text: 'run script'},
          {
            type: 'approval.request',
            sessionId: 's1',
            seq: 2,
            requestId: 'req-1',
            callId,
            action: {kind: 'exec', command: 'echo step1 >> data.log'},
          },
          {
            type: 'approval.resolved',
            sessionId: 's1',
            seq: 3,
            requestId: 'req-1',
            approved: true,
          },
          {
            type: 'approval.request',
            sessionId: 's1',
            seq: 4,
            requestId: 'req-2',
            callId,
            action: {kind: 'exec', command: 'echo step2 >> data.log'},
          },
        ],
      },
    ]);

    assert.match(
      recoveredToolText(multiApprovalRecovered, callId),
      /^Interrupted:/,
    );

    // Case B: tool already emitted output before requesting a mid-run approval.
    const outputBeforeApproval = recoverThread({history: [], events: []}, [
      {
        checkpoint: toolCallCheckpoint(callId, 'run_script'),
        events: [
          {type: 'turn.started', sessionId: 's1', seq: 1, text: 'run script'},
          {
            type: 'tool.output',
            sessionId: 's1',
            seq: 2,
            callId,
            chunk: 'wrote row 1\n',
          },
          {
            type: 'approval.request',
            sessionId: 's1',
            seq: 3,
            requestId: 'req-3',
            callId,
            action: {kind: 'exec', command: 'echo step2 >> data.log'},
          },
        ],
      },
    ]);

    assert.match(
      recoveredToolText(outputBeforeApproval, callId),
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

    const host = await createHost({
      env: testEnv(dataDir),
      storage: base,
      loadCatalog: false,
    });

    try {
      const project = host.context.store.createWorkspace({
        name: 'Approval Recovery',
        sources: [{kind: 'folder', path: repoDir}],
      });

      const thread = host.context.store.createThread(
        project.id,
        'Approved Command Crash',
      );

      await host.context.store.flush();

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

      await new Promise(resolve => setTimeout(resolve, 25));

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

      releaseResolvedWrite?.();
      await flushPromise;
      assert.equal(resolvedWriteCompleted, true);
      assert.equal(flushSettled, true);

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
