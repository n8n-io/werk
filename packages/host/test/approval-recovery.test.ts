import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {Checkpoint} from '@n8n-werk/core';
import type {CoreEvent} from '@n8n-werk/protocol';

import {
  type JournalEntry,
  recoverThread,
} from '../src/threads/thread-recovery.ts';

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
});
