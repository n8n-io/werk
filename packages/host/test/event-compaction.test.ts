import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';

import {
  compactEvents,
  extractToolCallDetail,
  INLINE_DETAIL_BYTES,
  MAX_EVENT_CALL_ID_LEN,
  MAX_PERSISTED_TOOL_OUTPUT,
  MAX_TAIL_BYTES,
  normalizeCallId,
  projectEventsForView,
  trimTailToByteBudget,
} from '../src/stores/workspace/event-compaction.ts';

const SID = 'test-session';

describe('event-compaction', () => {
  it('normalizeCallId keeps short ids intact and hashes oversized Gemini callIds deterministically', () => {
    assert.equal(normalizeCallId('call_123'), 'call_123');
    const exact64 = 'a'.repeat(MAX_EVENT_CALL_ID_LEN);
    assert.equal(normalizeCallId(exact64), exact64);

    const geminiId = 'call_' + 'X'.repeat(18_000);
    const h1 = normalizeCallId(geminiId);
    const h2 = normalizeCallId(geminiId);
    assert.equal(h1, h2);
    assert.ok(h1.startsWith('c_'));
    assert.ok(h1.length <= MAX_EVENT_CALL_ID_LEN);
    assert.notEqual(h1, normalizeCallId('call_' + 'Y'.repeat(18_000)));
  });

  it('compactEvents normalizes oversized callIds consistently across related events and dedupes placeholder tool.started', () => {
    const bigId = 'gemini_thought_' + 'Z'.repeat(10_000);
    const events: CoreEvent[] = [
      {sessionId: SID, seq: 0, type: 'turn.started', text: 'hi'},
      {
        sessionId: SID,
        seq: 1,
        type: 'tool.started',
        callId: bigId,
        tool: 'run_script',
        input: undefined,
        at: 100,
      },
      {
        sessionId: SID,
        seq: 2,
        type: 'tool.started',
        callId: bigId,
        tool: 'run_script',
        input: {title: 'Read files', code: 'return 1;'},
        at: 120,
      },
      {
        sessionId: SID,
        seq: 3,
        type: 'tool.output',
        callId: bigId,
        chunk: 'streaming chunk 1\n',
      },
      {
        sessionId: SID,
        seq: 4,
        type: 'tool.finished',
        callId: bigId,
        ok: true,
        output: 'final output',
        summary: 'Done',
      },
    ];

    const compacted = compactEvents(events);
    const expectedId = normalizeCallId(bigId);

    // Placeholder tool.started (seq 1) and superseded tool.output (seq 3) are dropped.
    assert.deepEqual(
      compacted.map(e => e.type),
      ['turn.started', 'tool.started', 'tool.finished'],
    );

    for (const e of compacted) {
      if ('callId' in e && e.callId) {
        assert.equal(e.callId, expectedId);
      }
    }

    // Keeps the real tool.started with input intact.
    const started = compacted[1]!;
    assert.equal(started.type, 'tool.started');
    assert.deepEqual(started.input, {title: 'Read files', code: 'return 1;'});
  });

  it('compactEvents bounds orphaned tool.output chunks when a tool never finishes with output', () => {
    const events: CoreEvent[] = [
      {sessionId: SID, seq: 0, type: 'turn.started', text: 'run build'},
      {
        sessionId: SID,
        seq: 1,
        type: 'tool.started',
        callId: 'c1',
        tool: 'run_command',
        input: {command: 'npm run build'},
      },
      // 120 chunks of 4 KiB each = 480 KiB of streaming logs.
      ...Array.from({length: 120}, (_, i): CoreEvent => ({
        sessionId: SID,
        seq: i + 2,
        type: 'tool.output',
        callId: 'c1',
        chunk: `line ${i}: ${'a'.repeat(4000)}\n`,
      })),
    ];

    const compacted = compactEvents(events);
    const outputs = compacted.filter(e => e.type === 'tool.output');
    assert.equal(outputs.length, 1);
    const totalLen = outputs.reduce(
      (sum, e) => sum + (e.type === 'tool.output' ? e.chunk.length : 0),
      0,
    );

    assert.ok(
      totalLen <= MAX_PERSISTED_TOOL_OUTPUT + 256,
      `expected bounded tail <= ${MAX_PERSISTED_TOOL_OUTPUT + 256}, got ${totalLen}`,
    );

    assert.ok(
      outputs[0]!.type === 'tool.output' &&
        outputs[0]!.chunk.includes('line 119:'),
      'keeps the most recent tail of output',
    );
  });

  it('projectEventsForView omits >4 KiB tool details while keeping summary keys, small calls, and inline-rendered tools intact', () => {
    const bigCode = 'x'.repeat(INLINE_DETAIL_BYTES + 2000);
    const bigOutput = 'y'.repeat(INLINE_DETAIL_BYTES + 3000);
    const bigHtml = '<div>' + 'h'.repeat(INLINE_DETAIL_BYTES + 2000) + '</div>';

    const raw: CoreEvent[] = [
      {sessionId: SID, seq: 0, type: 'turn.started', text: 'do work'},
      // Small tool call -> stays completely inline.
      {
        sessionId: SID,
        seq: 1,
        type: 'tool.started',
        callId: 'small',
        tool: 'read_file',
        input: {path: 'src/a.ts'},
      },
      {
        sessionId: SID,
        seq: 2,
        type: 'tool.finished',
        callId: 'small',
        ok: true,
        summary: 'ok',
        output: 'const a = 1;',
      },
      // Oversized run_script -> input + output + scriptSteps omitted, title preserved.
      {
        sessionId: SID,
        seq: 3,
        type: 'tool.started',
        callId: 'big',
        tool: 'run_script',
        input: {title: 'Inspect workspace', code: bigCode},
      },
      {
        sessionId: SID,
        seq: 4,
        type: 'tool.finished',
        callId: 'big',
        ok: true,
        summary: 'ok',
        output: bigOutput,
        scriptSteps: [
          {
            tool: 'fs.read',
            subject: 'src/a.ts',
            status: 'ok',
            output: bigOutput,
          },
        ],
      },
      // Inline-rendered tool (show_page) -> NEVER omitted even when large!
      {
        sessionId: SID,
        seq: 5,
        type: 'tool.started',
        callId: 'page',
        tool: 'show_page',
        input: {title: 'Diagram', html: bigHtml},
      },
      {
        sessionId: SID,
        seq: 6,
        type: 'tool.finished',
        callId: 'page',
        ok: true,
        summary: 'ok',
        output: bigOutput,
      },
    ];

    const projected = projectEventsForView(raw);

    // Small call untouched.
    assert.deepEqual(projected[1], raw[1]);
    assert.deepEqual(projected[2], raw[2]);

    // Big run_script projected.
    const pStart = projected[3]!;
    assert.equal(pStart.type, 'tool.started');
    assert.equal(pStart.detailsOmitted, true);
    assert.deepEqual(pStart.detailSeqs, [3]);
    assert.deepEqual(pStart.input, {title: 'Inspect workspace'});

    const pFinish = projected[4]!;
    assert.equal(pFinish.type, 'tool.finished');
    assert.equal(pFinish.detailsOmitted, true);
    assert.deepEqual(pFinish.detailSeqs, [3, 4]);
    assert.equal(pFinish.output, undefined);
    assert.deepEqual(pFinish.scriptSteps, [
      {tool: 'fs.read', subject: 'src/a.ts', status: 'ok'},
    ]);

    // Hydrating seqs [3, 4] recovers full original details.
    const detail = extractToolCallDetail([raw[3]!, raw[4]!]);
    assert.deepEqual(detail?.input, {
      title: 'Inspect workspace',
      code: bigCode,
    });

    assert.equal(detail?.output, bigOutput);
    assert.equal(detail?.scriptSteps?.length, 1);

    // show_page stays completely inline.
    assert.deepEqual(projected[5], raw[5]);
    assert.deepEqual(projected[6], raw[6]);
  });

  it('trimTailToByteBudget caps tail bytes on turn.started boundaries and never splits a single giant turn', () => {
    const events: CoreEvent[] = [];
    let seq = 0;

    for (let t = 0; t < 20; t++) {
      events.push(
        {sessionId: SID, seq: seq++, type: 'turn.started', text: `Turn ${t}`},
        {
          sessionId: SID,
          seq: seq++,
          type: 'assistant.delta',
          text: 'z'.repeat(60_000),
        },
        {
          sessionId: SID,
          seq: seq++,
          type: 'turn.finished',
          status: 'completed',
          usage: {inputTokens: 0, outputTokens: 0},
        },
      );
    }

    const trimmed = trimTailToByteBudget(events, MAX_TAIL_BYTES);
    assert.equal(trimmed.events[0]!.type, 'turn.started');
    assert.ok(trimmed.omittedFinishedTurns > 0);
    assert.ok(
      Buffer.byteLength(JSON.stringify(trimmed.events), 'utf8') <=
        MAX_TAIL_BYTES + 2048,
    );

    // Single giant turn > MAX_TAIL_BYTES is never split.
    const singleGiant: CoreEvent[] = [
      {sessionId: SID, seq: 0, type: 'turn.started', text: 'Huge turn'},
      {
        sessionId: SID,
        seq: 1,
        type: 'assistant.delta',
        text: 'q'.repeat(MAX_TAIL_BYTES + 100_000),
      },
      {
        sessionId: SID,
        seq: 2,
        type: 'turn.finished',
        status: 'completed',
        usage: {inputTokens: 0, outputTokens: 0},
      },
    ];

    const untrimmed = trimTailToByteBudget(singleGiant, MAX_TAIL_BYTES);
    assert.equal(untrimmed.events.length, singleGiant.length);
    assert.equal(untrimmed.omittedFinishedTurns, 0);
  });
});
