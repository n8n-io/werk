import assert from 'node:assert/strict';
import {describe, it} from 'node:test';

import {
  createScopedTelemetryClient,
  createTelemetryClient,
} from '../src/client.ts';
import {
  type BrowserClient,
  createPostHogBrowserAdapter,
} from '../src/posthog-browser.ts';
import {
  CompositeTelemetryAdapter,
  type TelemetryAdapter,
} from '../src/types.ts';

function memoryAdapter(name = 'mem') {
  const events: Array<{
    event: string;
    properties: Record<string, unknown>;
    distinctId?: string;
  }> = [];

  const errors: Array<{
    error: Error;
    properties: Record<string, unknown>;
    distinctId?: string;
  }> = [];

  const identifies: Array<{userId: string; traits?: Record<string, unknown>}> =
    [];

  let enabled = true;

  const adapter: TelemetryAdapter = {
    name,
    capture(event, properties, distinctId) {
      events.push({event, properties, distinctId});
    },
    captureException(error, properties, distinctId) {
      errors.push({error, properties, distinctId});
    },
    identify(userId, traits) {
      identifies.push({
        userId,
        traits: traits as Record<string, unknown> | undefined,
      });
    },
    reset() {},
    setSuperProperties() {},
    setEnabled(next) {
      enabled = next;
    },
    async flush() {},
    async shutdown() {},
  };

  return {adapter, events, errors, identifies, isEnabled: () => enabled};
}

describe('TelemetryClient', () => {
  it('merges super properties, respects defaultDistinctId, and gates on setEnabled', () => {
    const mem = memoryAdapter();
    const client = createTelemetryClient({
      adapter: mem.adapter,
      enabled: true,
      superProperties: {runtime: 'desktop-server', app_version: '1.0.0'},
      defaultDistinctId: 'host_123',
    });

    client.track('thread_created', {
      source: 'user',
      has_worktree: true,
      is_cloud_sandbox: false,
    });

    assert.equal(mem.events.length, 1);
    assert.equal(mem.events[0]?.distinctId, 'host_123');
    assert.equal(mem.events[0]?.properties.runtime, 'desktop-server');
    assert.equal(mem.events[0]?.properties.source, 'user');

    client.setEnabled(false);
    client.track('thread_created', {
      source: 'bot',
      has_worktree: false,
      is_cloud_sandbox: false,
    });

    assert.equal(mem.events.length, 1);
    assert.equal(mem.isEnabled(), false);
  });

  it('fans out across CompositeTelemetryAdapter and isolates adapter failures', () => {
    const mem = memoryAdapter('good');
    const broken: TelemetryAdapter = {
      name: 'broken',
      capture() {
        throw new Error('boom');
      },
      captureException() {
        throw new Error('boom');
      },
      identify() {
        throw new Error('boom');
      },
      reset() {},
      setSuperProperties() {},
      setEnabled() {},
      async flush() {},
      async shutdown() {},
    };

    const client = createTelemetryClient({
      adapter: new CompositeTelemetryAdapter([broken, mem.adapter]),
      enabled: true,
    });

    client.track('worktree_created', {kind: 'local', source: 'agent'});
    client.captureError(new Error('fail at /Users/alice/app.ts'), {
      error_source: 'host_rpc',
      method: 'createWorktree',
    });

    assert.equal(mem.events.length, 1);
    assert.equal(mem.errors.length, 1);
    assert.equal(mem.errors[0]?.error.message, 'fail at <home>/app.ts');
  });

  it('isolates per-account opt-out, reset, and shutdown in createScopedTelemetryClient', async () => {
    const mem = memoryAdapter();
    let resets = 0;
    let shutdowns = 0;
    const baseAdapter: TelemetryAdapter = {
      ...mem.adapter,
      reset() {
        resets += 1;
      },
      async shutdown() {
        shutdowns += 1;
      },
    };

    const base = createTelemetryClient({
      adapter: baseAdapter,
      enabled: true,
      superProperties: {runtime: 'cloud-server'},
    });

    const userA = createScopedTelemetryClient(base, {distinctId: 'acct_A'});
    const userB = createScopedTelemetryClient(base, {distinctId: 'acct_B'});

    // User A opts out -> must not affect User B or base.
    userA.setEnabled(false);
    assert.equal(userA.isEnabled(), false);
    assert.equal(userB.isEnabled(), true);
    assert.equal(base.isEnabled(), true);

    userA.track('thread_created', {
      source: 'user',
      has_worktree: false,
      is_cloud_sandbox: true,
    });

    userB.track('thread_created', {
      source: 'user',
      has_worktree: false,
      is_cloud_sandbox: true,
    });

    assert.equal(mem.events.length, 1);
    assert.equal(mem.events[0]?.distinctId, 'acct_B');

    // User B booting / enabling telemetry -> must not re-enable opted-out User A.
    userB.setEnabled(true);
    assert.equal(userA.isEnabled(), false);

    userA.track('thread_created', {
      source: 'user',
      has_worktree: false,
      is_cloud_sandbox: true,
    });

    userA.captureError(new Error('should be dropped'), {
      error_source: 'host_rpc',
    });

    assert.equal(mem.events.length, 1);
    assert.equal(mem.errors.length, 0);

    // Per-account reset/shutdown must not affect the shared process-wide base client.
    userA.reset();
    await userA.shutdown();
    assert.equal(resets, 0);
    assert.equal(shutdowns, 0);
    assert.equal(base.isEnabled(), true);
  });

  it('blocks startup events when initialized with enabled: false until opted in, and forwards hostId first', () => {
    const mem = memoryAdapter();
    let defaultIdSeen: string | undefined;
    const adapter: TelemetryAdapter = {
      ...mem.adapter,
      setDefaultDistinctId(id) {
        defaultIdSeen = id;
      },
    };

    const client = createTelemetryClient({
      adapter,
      enabled: false,
      superProperties: {runtime: 'desktop-renderer'},
    });

    // Startup events and identifies before settings resolve must be dropped.
    client.identify('acct_early', {email: 'early@example.com'});
    client.track('app_opened', {is_signed_in: true, host_mode: 'web'});
    client.captureError(new Error('early error'), {error_source: 'startup'});
    assert.equal(mem.identifies.length, 0);
    assert.equal(mem.events.length, 0);
    assert.equal(mem.errors.length, 0);

    // Host settings resolve with hostId and telemetryEnabled: true.
    client.setDefaultDistinctId('host_abc');
    assert.equal(defaultIdSeen, 'host_abc');
    client.setEnabled(true);
    client.track('app_opened', {is_signed_in: false, host_mode: 'web'});

    assert.equal(mem.events.length, 1);
    assert.equal(mem.events[0]?.distinctId, 'host_abc');
  });
});

describe('Browser telemetry', () => {
  it('cancels startup and queued events if consent changes during the import', async () => {
    const log: string[] = [];
    const adapter = createPostHogBrowserAdapter(
      {apiKey: 'test', host: 'https://example.invalid', optOutByDefault: true},
      async () => {
        log.push('load');

        return {
          init: () => {
            log.push('init');
          },
          opt_in_capturing: () => log.push('in'),
          opt_out_capturing: () => log.push('out'),
          identify: () => log.push('identify'),
          capture: (event: string) => {
            log.push(event);
          },
        } as unknown as BrowserClient;
      },
    );

    adapter.capture('disabled', {});
    assert.deepEqual(log, []);
    adapter.setEnabled(true);
    adapter.capture('cancelled', {});
    adapter.setEnabled(false);
    adapter.setEnabled(true);
    adapter.identify('test');
    adapter.capture('allowed', {});
    await adapter.flush();
    assert.deepEqual(log, [
      'load',
      'load',
      'init',
      'in',
      'identify',
      'allowed',
    ]);

    adapter.setEnabled(false);
    adapter.capture('disabled', {});
    assert.equal(log.at(-1), 'out');
  });

  it('retries loading on subsequent events after an import failure', async () => {
    const log: string[] = [];
    let attempts = 0;
    const adapter = createPostHogBrowserAdapter(
      {apiKey: 'test', host: 'https://example.invalid', optOutByDefault: true},
      async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('chunk load failed');
        log.push('load');

        return {
          init: () => log.push('init'),
          opt_in_capturing: () => log.push('in'),
          opt_out_capturing: () => log.push('out'),
          capture: (event: string) => log.push(event),
        } as unknown as BrowserClient;
      },
    );

    adapter.setEnabled(true);
    await adapter.flush();
    assert.equal(attempts, 1);
    assert.deepEqual(log, []);

    adapter.capture('recovered', {});
    await adapter.flush();
    assert.equal(attempts, 2);
    assert.deepEqual(log, ['load', 'init', 'in', 'recovered']);
  });
});
