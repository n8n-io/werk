import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {ModelMessage} from 'ai';

import {
  reduceCodingLedger,
  renderCodingLedger,
} from '../src/intelligence/memory/coding-ledger.ts';

function toolCallMsg(
  calls: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
  }[],
): ModelMessage {
  return {
    role: 'assistant',
    content: calls.map(c => ({type: 'tool-call' as const, ...c})),
  };
}

function toolResultMsg(
  results: {
    toolCallId: string;
    toolName: string;
    value: string;
    error?: boolean;
  }[],
): ModelMessage {
  return {
    role: 'tool',
    content: results.map(r => ({
      type: 'tool-result' as const,
      toolCallId: r.toolCallId,
      toolName: r.toolName,
      output: r.error
        ? {type: 'error-text' as const, value: r.value}
        : {type: 'text' as const, value: r.value},
    })),
  };
}

describe('coding-ledger deterministic reducer', () => {
  it('tracks modified, created, and read-only files and command statuses', () => {
    const history: ModelMessage[] = [
      {role: 'user', content: 'Fix the migration and run tests'},
      toolCallMsg([
        {
          toolCallId: 'c1',
          toolName: 'read_file',
          input: {
            path: 'packages/host/src/data/pg/migrations.ts',
            offset: 100,
            limit: 50,
          },
        },
        {
          toolCallId: 'c2',
          toolName: 'read_file',
          input: {
            path: 'packages/host/src/memory/thread-search.ts',
            offset: 1,
            limit: 80,
          },
        },
      ]),
      toolResultMsg([
        {toolCallId: 'c1', toolName: 'read_file', value: '100| ...'},
        {toolCallId: 'c2', toolName: 'read_file', value: '1| ...'},
      ]),
      toolCallMsg([
        {
          toolCallId: 'c3',
          toolName: 'edit_file',
          input: {
            path: 'packages/host/src/data/pg/migrations.ts',
            old_string: 'a',
            new_string: 'b',
          },
        },
        {
          toolCallId: 'c4',
          toolName: 'write_file',
          input: {
            path: 'packages/core/src/intelligence/memory/coding-ledger.ts',
            content: 'export {}',
          },
        },
      ]),
      toolResultMsg([
        {toolCallId: 'c3', toolName: 'edit_file', value: 'Edited'},
        {toolCallId: 'c4', toolName: 'write_file', value: 'Wrote'},
      ]),
      toolCallMsg([
        {
          toolCallId: 'c5',
          toolName: 'run_command',
          input: {command: 'pnpm --filter @n8n-loop/core typecheck'},
        },
        {
          toolCallId: 'c6',
          toolName: 'run_command',
          input: {command: 'pnpm --filter @n8n-loop/core test'},
        },
      ]),
      toolResultMsg([
        {toolCallId: 'c5', toolName: 'run_command', value: 'ok\n[exit code 0]'},
        {
          toolCallId: 'c6',
          toolName: 'run_command',
          value: 'AssertionError: expected 1 to equal 2\n[exit code 1]',
        },
      ]),
    ];

    const ledger = reduceCodingLedger(history);

    assert.equal(ledger.modifiedFiles.length, 2);
    assert.deepEqual(
      ledger.modifiedFiles.map(f => [f.path, f.action, f.edits]),
      [
        ['packages/host/src/data/pg/migrations.ts', 'edited', 1],
        [
          'packages/core/src/intelligence/memory/coding-ledger.ts',
          'created',
          1,
        ],
      ],
    );

    assert.equal(ledger.readOnlyFiles.length, 1);
    assert.equal(
      ledger.readOnlyFiles[0]!.path,
      'packages/host/src/memory/thread-search.ts',
    );
    assert.equal(ledger.readOnlyFiles[0]!.lastLineRange, 'L1-80');

    assert.equal(ledger.commands.length, 2);
    assert.equal(ledger.failingCommands.length, 1);
    assert.equal(ledger.failingCommands[0]!.exitCode, 1);
    assert.match(
      ledger.failingCommands[0]!.errorSnippet ?? '',
      /AssertionError/,
    );

    const rendered = renderCodingLedger(ledger);
    assert.ok(rendered);
    assert.match(
      rendered,
      /packages\/host\/src\/data\/pg\/migrations\.ts.*edited x1/,
    );
    assert.match(rendered, /coding-ledger\.ts.*created/);
    assert.match(rendered, /FAIL \(exit 1\)/);
  });

  it('returns undefined when there is no coding tool activity', () => {
    const ledger = reduceCodingLedger([
      {role: 'user', content: 'Hello'},
      {role: 'assistant', content: 'Hi there!'},
    ]);

    assert.equal(renderCodingLedger(ledger), undefined);
  });
});
