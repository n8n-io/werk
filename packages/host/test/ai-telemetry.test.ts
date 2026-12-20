import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import type {AiCallObservation} from '@n8n-werk/core';
import {
  createTelemetryClient,
  type TelemetryAdapter,
} from '@n8n-werk/telemetry';

import {createTelemetryAiObserver} from '../src/composition/usage';

function makeRecorder(): {
  adapter: TelemetryAdapter;
  events: Array<{event: string; properties: Record<string, unknown>}>;
  errors: Array<{error: Error; properties: Record<string, unknown>}>;
} {
  const events: Array<{event: string; properties: Record<string, unknown>}> =
    [];

  const errors: Array<{error: Error; properties: Record<string, unknown>}> = [];

  const adapter: TelemetryAdapter = {
    name: 'test-recorder',
    capture(event, properties) {
      events.push({event, properties});
    },
    captureException(error, properties) {
      errors.push({error, properties});
    },
    identify() {},
    reset() {},
    setSuperProperties() {},
    setEnabled() {},
    async flush() {},
    async shutdown() {},
  };

  return {adapter, events, errors};
}

describe('createTelemetryAiObserver', () => {
  it('captures model_call errors without emitting AI traces or requesting prompt content', () => {
    const {adapter, events, errors} = makeRecorder();
    const telemetry = createTelemetryClient({
      adapter,
      enabled: true,
      defaultDistinctId: 'host_1',
    });

    const observer = createTelemetryAiObserver(telemetry);
    assert.equal(observer.wantsContent?.(), false);

    const rateLimitError = new Error('Too Many Requests');

    const errorObs: AiCallObservation = {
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
    };

    observer(errorObs);

    observer({
      ...errorObs,
      status: 'aborted',
      error: new DOMException('Aborted', 'AbortError'),
    });

    observer({
      ...errorObs,
      status: 'ok',
      error: undefined,
    });

    assert.equal(events.length, 0);
    assert.equal(errors.length, 1);
    assert.equal(errors[0]?.error.message, 'Too Many Requests');
    assert.equal(errors[0]?.properties.error_source, 'model_call');
    assert.equal(errors[0]?.properties.provider, 'openai');
  });
});
