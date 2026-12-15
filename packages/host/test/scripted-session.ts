import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

import {LocalSandbox} from '@n8n-loop/sandbox';
import {simulateReadableStream} from 'ai';

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

export function tempSandbox() {
  const dir = mkdtempSync(join(tmpdir(), 'loop-session-'));

  return {dir, sandbox: new LocalSandbox({root: dir, isolation: 'none'})};
}

export function textChunks(text: string) {
  return [
    {type: 'text-start', id: 't'} as const,
    {type: 'text-delta', id: 't', delta: text} as const,
    {type: 'text-end', id: 't'} as const,
    {
      type: 'finish',
      usage,
      finishReason: {unified: 'stop', raw: 'end_turn'},
    } as const,
  ];
}

export function textStep(text: string) {
  return {stream: simulateReadableStream({chunks: textChunks(text)})};
}

export function callsStep([toolName, input, toolCallId]: [
  string,
  object,
  string,
]) {
  const chunks = [
    {
      type: 'tool-call',
      toolCallId,
      toolName,
      input: JSON.stringify(input),
    } as const,
    {
      type: 'finish',
      usage,
      finishReason: {unified: 'tool-calls', raw: 'tool_use'},
    } as const,
  ];

  return {stream: simulateReadableStream({chunks})};
}
