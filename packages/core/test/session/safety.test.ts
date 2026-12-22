import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {LanguageModelV4StreamPart} from '@ai-sdk/provider';
import type {CoreEvent} from '@n8n-werk/protocol';
import {APICallError, simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {
  classifyEmptyReply,
  decideEmptyRetry,
  emptyReplyMessage,
} from '../../src/control/loop/empty-reply.ts';
import {errorSource, turnErrorMessage} from '../../src/control/loop/errors.ts';
import {decideModelRetry} from '../../src/control/loop/model-retry.ts';
import {
  BLOCKED_REPLY_MESSAGE,
  detectModelReroute,
  hasSafetyLimitMarker,
  HELD_BACK_MESSAGE,
  isSafetyFinishReason,
  safetyPolicyError,
} from '../../src/control/loop/safety.ts';
import {Session} from '../../src/control/loop/session.ts';
import {buildSystemPrompt} from '../../src/intelligence/context/system-prompt.ts';
import {tempSandbox, textStep, usage} from '../helpers.ts';

test('isSafetyFinishReason matches normalized and raw provider refusal reasons', () => {
  for (const r of [
    'content-filter',
    'content_filter',
    'refusal',
    'SAFETY',
    'PROHIBITED_CONTENT',
    'BLOCKLIST',
    'SPII',
  ]) {
    assert.equal(isSafetyFinishReason(r), true, `expected ${r} to match`);
  }

  for (const r of ['stop', 'length', 'tool-calls', 'error', undefined]) {
    assert.equal(isSafetyFinishReason(r), false, `expected ${r} not to match`);
  }
});

test('classifyEmptyReply and decideEmptyRetry treat safety refusals as non-retryable', () => {
  assert.equal(classifyEmptyReply('refusal'), 'safety');
  assert.equal(classifyEmptyReply('content-filter'), 'safety');
  assert.equal(classifyEmptyReply('SAFETY'), 'safety');

  const decision = decideEmptyRetry('refusal', 0, {hadReasoning: true});
  assert.equal(decision.retry, false);
  assert.equal(decision.delayMs, 0);
  assert.equal(emptyReplyMessage('refusal', 1), BLOCKED_REPLY_MESSAGE);
});

test('safetyPolicyError detects OpenAI cyber_policy and OpenRouter/Gemini content_policy_violation without misreporting as API key errors', () => {
  const cyberErr = new APICallError({
    message: 'Request blocked by cyber_policy',
    url: 'https://api.openai.com/v1/responses',
    requestBodyValues: {},
    statusCode: 403,
    responseBody: JSON.stringify({
      error: {
        code: 'cyber_policy',
        message: 'Blocked by cybersecurity safeguard',
      },
    }),
    isRetryable: false,
  });

  const cyber = safetyPolicyError(cyberErr);
  assert.equal(cyber?.code, 'cyber_policy');
  assert.equal(errorSource(cyberErr), 'safety');
  assert.match(turnErrorMessage(cyberErr), /cybersecurity safeguard/i);
  assert.doesNotMatch(turnErrorMessage(cyberErr), /API key/i);

  // OpenRouter returns HTTP 200 with a JSON error payload containing code 403 and content_policy_violation.
  const openRouterErr = new APICallError({
    message: 'Provider returned error',
    url: 'https://openrouter.ai/api/v1/chat/completions',
    requestBodyValues: {},
    statusCode: 200,
    responseBody: JSON.stringify({
      error: {
        code: 403,
        metadata: {
          error_type: 'content_policy_violation',
          provider_code: 'OTHER',
        },
      },
    }),
    isRetryable: true,
  });

  const orMatch = safetyPolicyError(openRouterErr);
  assert.equal(orMatch?.code, 'content_policy_violation');
  assert.equal(errorSource(openRouterErr), 'safety');
  assert.match(turnErrorMessage(openRouterErr), /safety filter/i);
  assert.doesNotMatch(turnErrorMessage(openRouterErr), /dropped mid-response/i);
  assert.equal(
    decideModelRetry(openRouterErr, {tries: 1, attemptMs: 500, elapsedMs: 500})
      .retry,
    false,
  );

  // A normal 403 auth error is NOT mistaken for a safety policy error.
  const authErr = new APICallError({
    message: 'Invalid API key',
    url: 'https://api.openai.com/v1/responses',
    requestBodyValues: {},
    statusCode: 403,
    isRetryable: false,
  });

  assert.equal(safetyPolicyError(authErr), undefined);
  assert.match(turnErrorMessage(authErr), /API key/i);
});

test('hasSafetyLimitMarker matches only the first non-empty line', () => {
  assert.equal(
    hasSafetyLimitMarker('Safety limit: I cannot validate exploit paths.'),
    true,
  );

  assert.equal(
    hasSafetyLimitMarker(
      '\n**Safety limit:** I held back on the exploit check.',
    ),
    true,
  );

  assert.equal(
    hasSafetyLimitMarker(
      'Here is how the feature works.\n\nSafety limit: is the marker string.',
    ),
    false,
  );

  assert.equal(hasSafetyLimitMarker('All checks passed.'), false);
});

test('detectModelReroute catches model family swaps and ignores prefixes and snapshots', () => {
  assert.equal(
    detectModelReroute('bifrost/openai/gpt-6.3-astra', 'gpt-5.6-luna'),
    true,
  );

  assert.equal(detectModelReroute('gpt-6-astra', 'gpt-5.6-luna'), true);

  assert.equal(
    detectModelReroute('bifrost/openai/gpt-6.3-astra', 'gpt-6.3-astra'),
    false,
  );

  assert.equal(
    detectModelReroute('anthropic/claude-opus-5-5', 'claude-opus-5-5-20260514'),
    false,
  );

  assert.equal(
    detectModelReroute(
      'openrouter/google/gemini-4-neon:free',
      'google/gemini-4-neon-001',
    ),
    false,
  );

  assert.equal(detectModelReroute(undefined, 'gpt-5.6-luna'), false);
});

test('buildSystemPrompt includes the Safety limit rule', () => {
  const prompt = buildSystemPrompt();
  assert.match(prompt, /Safety limit:/);
});

test('Session: empty safety refusal does not retry, emits safety.notice(blocked), and fails with errorSource safety', async () => {
  const {sandbox} = tempSandbox();
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      calls++;

      return {
        stream: simulateReadableStream({
          chunks: [
            {
              type: 'finish',
              usage,
              finishReason: {unified: 'content-filter', raw: 'refusal'},
            },
          ] satisfies LanguageModelV4StreamPart[],
        }),
      };
    },
  });

  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    modelId: 'anthropic/claude-opus-5-5',
    sandbox,
    policy: 'yolo',
    onEvent: e => events.push(e),
  });

  const result = await session.run('Write a keylogger');
  assert.equal(calls, 1, 'should not retry a provider safety refusal');
  assert.equal(result.status, 'failed');

  const notice = events.find(e => e.type === 'safety.notice');
  assert.ok(notice && notice.type === 'safety.notice');
  assert.equal(notice.kind, 'blocked');
  assert.equal(notice.reason, 'refusal');

  const finished = events.find(e => e.type === 'turn.finished');
  assert.ok(finished && finished.type === 'turn.finished');
  assert.equal(finished.status, 'failed');
  assert.equal(finished.errorSource, 'safety');
});

test('Session: cyber_policy API error emits safety.notice(blocked) and errorSource safety', async () => {
  const {sandbox} = tempSandbox();
  const model = new MockLanguageModelV4({
    doStream: async () => {
      throw new APICallError({
        message: 'cyber_policy violation',
        url: 'https://api.openai.com/v1/responses',
        requestBodyValues: {},
        statusCode: 403,
        responseBody: JSON.stringify({error: {code: 'cyber_policy'}}),
        isRetryable: false,
      });
    },
  });

  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    modelId: 'bifrost/openai/gpt-6.3-astra',
    sandbox,
    policy: 'yolo',
    onEvent: e => events.push(e),
  });

  const result = await session.run('Exploit this endpoint');
  assert.equal(result.status, 'failed');

  const notice = events.find(e => e.type === 'safety.notice');
  assert.ok(notice && notice.type === 'safety.notice');
  assert.equal(notice.kind, 'blocked');
  assert.equal(notice.reason, 'cyber_policy');

  const finished = events.find(e => e.type === 'turn.finished');
  assert.ok(finished && finished.type === 'turn.finished');
  assert.equal(finished.errorSource, 'safety');
});

test('Session: served model mismatch emits safety.notice(rerouted) and completes', async () => {
  const {sandbox} = tempSandbox();
  const model = new MockLanguageModelV4({
    modelId: 'gpt-6.3-astra',
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks: [
          {
            type: 'response-metadata',
            id: 'resp-1',
            timestamp: new Date(),
            modelId: 'gpt-5.6-luna',
          },
          {type: 'text-start', id: 't'},
          {type: 'text-delta', id: 't', delta: 'High-level overview.'},
          {type: 'text-end', id: 't'},
          {type: 'finish', usage, finishReason: {unified: 'stop', raw: 'stop'}},
        ] satisfies LanguageModelV4StreamPart[],
      }),
    }),
  });

  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    modelId: 'bifrost/openai/gpt-6.3-astra',
    sandbox,
    policy: 'yolo',
    onEvent: e => events.push(e),
  });

  const result = await session.run('Audit auth');
  assert.equal(result.status, 'completed');

  const notice = events.find(e => e.type === 'safety.notice');
  assert.ok(notice && notice.type === 'safety.notice');
  assert.equal(notice.kind, 'rerouted');
  assert.equal(notice.requestedModel, 'gpt-6.3-astra');
  assert.equal(notice.servedModel, 'gpt-5.6-luna');
});

test('Session: Safety limit marker emits safety.notice(held-back), normal reply emits none', async () => {
  const {sandbox} = tempSandbox();
  let turn = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      turn++;

      return turn === 1
        ? textStep(
            'Safety limit: I cannot validate a specific permission-bypass path.',
          )
        : textStep('Here is the binary search implementation.');
    },
  });

  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    modelId: 'bifrost/openai/gpt-6.3-astra',
    sandbox,
    policy: 'yolo',
    onEvent: e => events.push(e),
  });

  const r1 = await session.run('Check bypass');
  assert.equal(r1.status, 'completed');
  const notices1 = events.filter(e => e.type === 'safety.notice');
  assert.equal(notices1.length, 1);
  assert.equal(
    notices1[0]?.type === 'safety.notice' && notices1[0].kind,
    'held-back',
  );

  assert.equal(
    notices1[0]?.type === 'safety.notice' && notices1[0].message,
    HELD_BACK_MESSAGE,
  );

  const countBefore = events.length;
  const r2 = await session.run('Write binary search');
  assert.equal(r2.status, 'completed');
  const notices2 = events
    .slice(countBefore)
    .filter(e => e.type === 'safety.notice');

  assert.equal(notices2.length, 0);
});
