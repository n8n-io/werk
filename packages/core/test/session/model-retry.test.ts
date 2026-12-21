import assert from 'node:assert/strict';
import {test} from 'node:test';

import type {CoreEvent} from '@n8n-werk/protocol';
import {APICallError, simulateReadableStream} from 'ai';
import {MockLanguageModelV4} from 'ai/test';

import {
  decideModelRetry,
  FAST_FAILURE_MS,
  MAX_MODEL_TRIES,
  shortRetryReason,
} from '../../src/control/loop/model-retry.ts';
import {Session} from '../../src/index.ts';
import {tempSandbox} from '../helpers.ts';

function apiError(
  statusCode: number,
  message: string,
  responseHeaders?: Record<string, string>,
): APICallError {
  return new APICallError({
    message,
    url: 'https://example.test/v1/messages',
    requestBodyValues: {},
    statusCode,
    responseHeaders,
    isRetryable: statusCode === 429 || statusCode >= 500,
  });
}

test('decideModelRetry retries quick 503s with bounded backoff', () => {
  const err = apiError(503, 'Service Unavailable');
  const d1 = decideModelRetry(err, {
    tries: 1,
    attemptMs: 1_500,
    elapsedMs: 1_500,
  });

  assert.deepEqual(d1, {retry: true, delayMs: 2_000, reason: '503 overloaded'});

  const d2 = decideModelRetry(err, {
    tries: 2,
    attemptMs: 2_000,
    elapsedMs: 5_500,
  });

  assert.deepEqual(d2, {retry: true, delayMs: 4_000, reason: '503 overloaded'});

  const d3 = decideModelRetry(err, {
    tries: MAX_MODEL_TRIES,
    attemptMs: 500,
    elapsedMs: 10_000,
  });

  assert.deepEqual(d3, {retry: false, delayMs: 0});
});

test('decideModelRetry does not retry slow failures that already waited > FAST_FAILURE_MS', () => {
  const err = apiError(
    503,
    'This model is currently experiencing high demand.',
  );

  const d = decideModelRetry(err, {
    tries: 1,
    attemptMs: FAST_FAILURE_MS + 1,
    elapsedMs: FAST_FAILURE_MS + 1,
  });

  assert.deepEqual(d, {retry: false, delayMs: 0});
});

test('decideModelRetry respects retry-after header when short and falls back when >= 60s', () => {
  const shortWait = apiError(429, 'Rate limit', {'retry-after': '5'});
  assert.deepEqual(
    decideModelRetry(shortWait, {tries: 1, attemptMs: 500, elapsedMs: 500}),
    {retry: true, delayMs: 5_000, reason: '429 rate limited'},
  );

  // When retry-after is >= 60s, retryDelay ignores it and falls back to backoff;
  // when elapsed + delay would exceed RETRY_WINDOW_MS (60s), decideModelRetry refuses.
  const late = apiError(503, 'Overloaded');
  assert.deepEqual(
    decideModelRetry(late, {tries: 1, attemptMs: 500, elapsedMs: 59_000}),
    {retry: false, delayMs: 0},
  );
});

test('decideModelRetry does not retry non-transient 400/401 errors', () => {
  const badKey = apiError(401, 'Invalid API key');
  assert.deepEqual(
    decideModelRetry(badKey, {tries: 1, attemptMs: 200, elapsedMs: 200}),
    {retry: false, delayMs: 0},
  );
});

test('shortRetryReason summarizes status codes concisely', () => {
  assert.equal(
    shortRetryReason(apiError(503, 'High demand')),
    '503 overloaded',
  );

  assert.equal(shortRetryReason(apiError(429, 'Too many')), '429 rate limited');
  assert.equal(
    shortRetryReason(apiError(502, 'Bad gateway')),
    '502 server error',
  );

  assert.equal(
    shortRetryReason(
      new APICallError({
        message: 'Cannot connect',
        url: 'https://example.test',
        requestBodyValues: {},
        isRetryable: true,
      }),
    ),
    'Connection error',
  );
});

test('Session retries a quick 503, emits model.status events, and recovers', async () => {
  const {sandbox} = tempSandbox();
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: async () => {
      calls++;

      if (calls === 1) {
        throw apiError(503, 'Service Unavailable', {'retry-after-ms': '20'});
      }

      return {
        stream: simulateReadableStream({
          chunks: [
            {type: 'text-start', id: 't1'},
            {type: 'text-delta', id: 't1', delta: 'Recovered!'},
            {type: 'text-end', id: 't1'},
            {
              type: 'finish',
              finishReason: {unified: 'stop', raw: undefined},
              usage: {
                inputTokens: {
                  total: 10,
                  noCache: 10,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: {total: 5, text: 5, reasoning: 0},
              },
            },
          ],
        }),
      };
    },
  });

  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    sandbox,
    onEvent: e => events.push(e),
  });

  await session.handle({type: 'session.message', text: 'hello'});
  const done = events.find(e => e.type === 'turn.finished');
  assert.equal(done?.type === 'turn.finished' && done.status, 'completed');
  assert.equal(calls, 2);

  const statuses = events.filter(
    (e): e is Extract<CoreEvent, {type: 'model.status'}> =>
      e.type === 'model.status',
  );

  assert.deepEqual(
    statuses.map(s => ({
      phase: s.phase,
      attempt: s.attempt,
      maxAttempts: s.maxAttempts,
      reason: s.reason,
    })),
    [
      {
        phase: 'retrying',
        attempt: 2,
        maxAttempts: 3,
        reason: '503 overloaded',
      },
      {
        phase: 'waiting',
        attempt: 2,
        maxAttempts: 3,
        reason: '503 overloaded',
      },
    ],
  );
});

test('Session aborts a hanging model call after firstResponseTimeoutMs', async () => {
  const {sandbox} = tempSandbox();
  let calls = 0;
  const model = new MockLanguageModelV4({
    doStream: ({abortSignal}) => {
      calls++;

      return new Promise((_resolve, reject) => {
        abortSignal?.addEventListener('abort', () => {
          reject(abortSignal.reason ?? new Error('aborted'));
        });
      });
    },
  });

  const events: CoreEvent[] = [];
  const session = new Session({
    model,
    sandbox,
    firstResponseTimeoutMs: 60,
    onEvent: e => events.push(e),
  });

  await session.handle({type: 'session.message', text: 'hello'});
  const done = events.find(e => e.type === 'turn.finished');
  assert.equal(done?.type === 'turn.finished' && done.status, 'failed');
  assert.equal(calls, 1);
  assert.match(
    done?.type === 'turn.finished' ? (done.error ?? '') : '',
    /The model provider did not respond within/,
  );
});

test('Session preserves quietMs when SDK flushes reasoning-end right before a stream error', async () => {
  const {sandbox} = tempSandbox();
  const realNow = Date.now;
  let now = 1_000_000;
  Date.now = () => now;

  try {
    const model = new MockLanguageModelV4({
      doStream: async () => {
        let phase = 0;

        return {
          stream: new ReadableStream({
            async pull(controller) {
              if (phase === 0) {
                phase = 1;
                controller.enqueue({type: 'reasoning-start', id: 'r1'});
                controller.enqueue({
                  type: 'reasoning-delta',
                  id: 'r1',
                  delta: 'thinking...',
                });

                return;
              }

              // Let the consumer read reasoning-delta before advancing the clock.
              await new Promise(r => setTimeout(r, 10));
              // Simulate a 65s stall before the upstream closes the stream and the SDK flushes reasoning-end.
              now += 65_000;
              controller.enqueue({type: 'reasoning-end', id: 'r1'});
              controller.enqueue({
                type: 'error',
                error: Object.assign(new Error('terminated'), {
                  code: 'UND_ERR_SOCKET',
                }),
              });

              controller.close();
            },
          }),
        };
      },
    });

    const events: CoreEvent[] = [];
    const session = new Session({
      model,
      sandbox,
      onEvent: e => events.push(e),
    });

    await session.handle({type: 'session.message', text: 'hello'});
    const done = events.find(e => e.type === 'turn.finished');
    assert.equal(done?.type === 'turn.finished' && done.status, 'failed');
    const errorText = done?.type === 'turn.finished' ? (done.error ?? '') : '';
    assert.match(errorText, /nothing had arrived for the last 1m 5s/);
    assert.doesNotMatch(errorText, /mid-reply/);
  } finally {
    Date.now = realNow;
  }
});
