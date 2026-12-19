import assert from 'node:assert/strict';
import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';

import type {LanguageModelV4StreamPart} from '@ai-sdk/provider';
import type {CoreEvent} from '@n8n-loop/protocol';
import {LocalSandbox} from '@n8n-loop/sandbox';
import {simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {markSubscriptionModel, Session} from '../../src/index.ts';

const usage = {
  inputTokens: {total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0},
  outputTokens: {total: 5, text: 5, reasoning: 0},
};

const text = () => {
  const chunks: LanguageModelV4StreamPart[] = [
    {type: 'text-start', id: 't'},
    {type: 'text-delta', id: 't', delta: 'pong'},
    {type: 'text-end', id: 't'},
    {type: 'finish', usage, finishReason: {unified: 'stop', raw: 'end_turn'}},
  ];

  return {stream: simulateReadableStream({chunks})};
};

async function stepsFor(plan: boolean) {
  const model = new MockLanguageModelV4({doStream: [text()]});
  if (plan) markSubscriptionModel(model, 'claude-cli');
  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    policy: 'ask',
    sandbox: new LocalSandbox({
      root: mkdtempSync(path.join(tmpdir(), 'rokura-plan-')),
      isolation: 'none',
    }),
    onEvent: e => events.push(e),
  });

  await session.handle({type: 'session.message', text: 'ping'});

  return events.flatMap(e =>
    e.type === 'context.updated' && e.step ? [e.step] : [],
  );
}

test("a plan model's steps are marked as plan calls, an API model's aren't", async () => {
  const plan = await stepsFor(true);
  assert.ok(plan.length > 0);
  assert.ok(plan.every(s => s.subscription === true));

  const api = await stepsFor(false);
  assert.ok(api.length > 0);
  assert.ok(api.every(s => s.subscription === undefined));
});
