import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {AiCallObservation} from '@n8n-loop/core';
import {
  type AiGenerationEvent,
  createTelemetryClient,
  type TelemetryAdapter,
} from '@n8n-loop/telemetry';

import {createTelemetryAiObserver} from '../src/composition/usage';

function makeRecorder(): {
  adapter: TelemetryAdapter;
  generations: AiGenerationEvent[];
  errors: Array<{error: Error; properties: Record<string, unknown>}>;
} {
  const generations: AiGenerationEvent[] = [];
  const errors: Array<{error: Error; properties: Record<string, unknown>}> = [];

  const adapter: TelemetryAdapter = {
    name: 'test-recorder',
    capture() {},
    captureException(error, properties) {
      errors.push({error, properties});
    },
    captureAiGeneration(event) {
      generations.push(event);
    },
    identify() {},
    reset() {},
    setSuperProperties() {},
    setEnabled() {},
    async flush() {},
    async shutdown() {},
  };

  return {adapter, generations, errors};
}

describe('createTelemetryAiObserver', () => {
  it('forwards generation metrics including reasoning tokens, cache tokens, and cost', () => {
    const {adapter, generations, errors} = makeRecorder();
    const telemetry = createTelemetryClient({
      adapter,
      enabled: true,
      defaultDistinctId: 'host_1',
    });

    const observer = createTelemetryAiObserver(telemetry);
    const obs: AiCallObservation = {
      traceId: 'trace-1',
      sessionId: 'thread-1',
      spanId: 'span-1',
      spanName: 'agent',
      feature: 'agent',
      threadId: 'thread-1',
      providerId: 'anthropic',
      apiModel: 'claude-sonnet-4-6',
      modelId: 'anthropic/claude-sonnet-4-6',
      stream: true,
      latencySeconds: 1.5,
      timeToFirstTokenSeconds: 0.25,
      status: 'ok',
      stopReason: 'stop',
      usage: {
        input: 100,
        noCache: 70,
        output: 50,
        cacheRead: 20,
        cacheWrite: 10,
        cacheWrite1h: 5,
        reasoning: 30,
      },
      cost: {
        input: 0.001,
        output: 0.002,
        cacheRead: 0.0001,
        cacheWrite: 0.0002,
        total: 0.0033,
        estimated: false,
      },
      input: [{role: 'user', content: 'Hello'}],
      output: [{role: 'assistant', content: 'World'}],
    };

    observer(obs);

    assert.equal(generations.length, 1);
    assert.equal(errors.length, 0);
    assert.equal(generations[0]?.traceId, 'trace-1');
    assert.equal(generations[0]?.reasoningTokens, 30);
    assert.equal(generations[0]?.cacheReadTokens, 20);
    assert.equal(generations[0]?.cacheWriteTokens, 10);
    assert.equal(generations[0]?.cacheWrite1hTokens, 5);
    assert.equal(generations[0]?.totalCostUsd, 0.0033);
    assert.equal(generations[0]?.isError, false);
  });

  it('captures model_call errors with httpStatus and skips captureError on aborts', () => {
    const {adapter, generations, errors} = makeRecorder();
    const telemetry = createTelemetryClient({
      adapter,
      enabled: true,
      defaultDistinctId: 'host_1',
    });

    const observer = createTelemetryAiObserver(telemetry);
    const rateLimitError = new Error('Too Many Requests');

    observer({
      traceId: 'trace-err',
      sessionId: 'thread-1',
      spanId: 'span-err',
      spanName: 'agent',
      feature: 'agent',
      providerId: 'openai',
      apiModel: 'gpt-5-mini',
      modelId: 'openai/gpt-5-mini',
      stream: false,
      latencySeconds: 0.4,
      status: 'error',
      httpStatus: 429,
      usage: null,
      cost: null,
      error: rateLimitError,
    });

    observer({
      traceId: 'trace-abort',
      sessionId: 'thread-1',
      spanId: 'span-abort',
      spanName: 'agent',
      feature: 'agent',
      providerId: 'openai',
      apiModel: 'gpt-5-mini',
      modelId: 'openai/gpt-5-mini',
      stream: true,
      latencySeconds: 0.1,
      status: 'aborted',
      usage: null,
      cost: null,
      error: new DOMException('Aborted', 'AbortError'),
    });

    assert.equal(generations.length, 2);
    assert.equal(generations[0]?.isError, true);
    assert.equal(generations[0]?.httpStatus, 429);
    assert.equal(generations[0]?.error, 'Too Many Requests');
    assert.equal(generations[1]?.isError, false);

    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.error.message, 'Too Many Requests');
    assert.equal(errors[0]?.properties.error_source, 'model_call');
    assert.equal(errors[0]?.properties.provider, 'openai');
  });

  it('asks for the prompt and reply of calls only while AI observability is on', () => {
    const telemetry = createTelemetryClient({
      adapter: makeRecorder().adapter,
      enabled: true,
      aiObservabilityEnabled: false,
      defaultDistinctId: 'host_1',
    });

    const observer = createTelemetryAiObserver(telemetry);
    assert.equal(observer.wantsContent?.(), false);
    telemetry.setAiObservabilityEnabled(true);
    assert.equal(observer.wantsContent?.(), true);
  });
});
