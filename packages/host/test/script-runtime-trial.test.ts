import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test, type TestContext} from 'node:test';

import {LocalSandbox} from '@n8n-werk/sandbox';
import {
  createTelemetryClient,
  type TelemetryAdapter,
} from '@n8n-werk/telemetry';

import {hostId} from '../src/host-id';
import {connectInMemory, createHost} from '../src/index';
import {ScriptRuntimeTrial} from '../src/threads/script-runtime-trial';
import {TurnMetrics} from '../src/threads/script-telemetry';
import {testEnv} from './host-env';

function fixture(t: TestContext) {
  const data = mkdtempSync(join(tmpdir(), 'werk-trial-'));
  t.after(() => rmSync(data, {recursive: true, force: true}));
  const install = hostId(data);
  const events: {
    event: string;
    properties: Record<string, unknown>;
    id?: string;
  }[] = [];

  const adapter: TelemetryAdapter = {
    name: 'test',
    capture(event, properties, id) {
      events.push({event, properties, id});
    },
    identify() {},
    reset() {},
    captureException() {},
    setSuperProperties() {},
    setEnabled() {},
    async flush() {},
    async shutdown() {},
    async evaluateFlag() {
      return 'python';
    },
  };

  const telemetry = createTelemetryClient({
    adapter,
    defaultDistinctId: install,
    superProperties: {runtime: 'desktop-server', install_id: install},
  });

  telemetry.identify('account');
  const settings = {
    hostId: install,
    telemetryEnabled: true,
    scriptRuntime: undefined as undefined | 'javascript',
  };

  const trial = (available = true) =>
    new ScriptRuntimeTrial(data, settings, telemetry, async () => available);

  return {trial, events, adapter, settings, telemetry, data, install};
}

test('no lookup for overrides or opt-out; no exposure on lookup, unsupported, offline or disabled', async t => {
  const {trial, events, adapter, settings, telemetry} = fixture(t);
  let calls = 0;

  adapter.evaluateFlag = async () => {
    calls++;

    return 'control';
  };

  settings.scriptRuntime = 'javascript';
  await trial().refresh();
  settings.scriptRuntime = undefined;
  telemetry.setEnabled(false);
  await trial().refresh();
  assert.equal(calls, 0);
  telemetry.setEnabled(true);
  const unsupported = trial(false);
  await unsupported.refresh();
  assert.equal(unsupported.assignment(), undefined);
  const current = trial();
  await current.refresh();
  assert.deepEqual(current.assignment(), {
    runtime: 'javascript',
    variant: 'control',
    fallback: false,
  });

  for (const value of [false, true, 'other', undefined]) {
    current.reset();
    adapter.evaluateFlag = async () => value;
    await current.refresh();
    assert.equal(current.assignment(), undefined);
  }

  assert.equal(events.length, 0);
});

test('rolling window spans restarts; errors and deadlines count once and fallback stays assigned', async t => {
  const {trial, events, install} = fixture(t);
  const first = trial();
  await first.refresh();
  const offer = first.assignment();
  assert.ok(offer);
  first.offer(offer);
  first.offer(offer);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.id, install);
  first.record(offer, 'python', true);
  for (let i = 0; i < 9; i++) first.record(offer, 'python', false);
  first.record(offer, 'python', true);
  first.record(offer, 'javascript', true);
  const next = trial();
  await next.refresh();
  assert.equal(next.assignment()?.fallback, false);
  const resumed = next.assignment();
  assert.ok(resumed);
  next.offer(resumed);
  assert.equal(events.length, 1);
  const metrics = new TurnMetrics(
    'javascript',
    undefined,
    next.assignment(),
    next,
  );

  const call = {
    runtime: 'python' as const,
    stepCount: 0,
    catalogCalls: [],
    deadlineExceeded: true,
  };

  metrics.script(call, true);
  assert.equal(next.assignment()?.fallback, false);
  metrics.script(call, false);
  assert.equal(next.assignment()?.fallback, true);
  metrics.script(
    {...call, runtime: 'javascript', deadlineExceeded: false},
    false,
  );

  metrics.finishTrial('python', 55, 'error', 0);
  for (let i = 0; i < 10; i++) next.record(offer, 'python', false);
  const restart = trial();
  await restart.refresh();
  assert.deepEqual(restart.assignment(), {
    runtime: 'javascript',
    variant: 'python',
    fallback: true,
  });

  new TurnMetrics(
    'javascript',
    undefined,
    restart.assignment(),
    restart,
  ).finishTrial('javascript', 100, 'completed');

  assert.deepEqual(
    events.slice(1).map(e => e.properties),
    [
      {
        runtime: 'desktop-server',
        install_id: install,
        variant: 'python',
        fallback: false,
        outcome: 'error',
        active_duration_ms: 55,
        script_call_count: 3,
        script_error_count: 2,
        cost_usd: 0,
      },
      {
        runtime: 'desktop-server',
        install_id: install,
        variant: 'python',
        fallback: true,
        outcome: 'completed',
        active_duration_ms: 100,
        script_call_count: 0,
        script_error_count: 0,
      },
    ],
  );
});

test('a cached session switches on enrollment and fallback without changing user settings', async t => {
  const {data, telemetry, adapter, events} = fixture(t);
  let resolve!: (value: string) => void;
  adapter.evaluateFlag = () =>
    new Promise<string>(r => {
      resolve = r;
    });

  const host = await createHost({
    env: {...testEnv(data), desktop: {} as never, telemetry},
    loadCatalog: false,
  });

  const model = {
    specificationVersion: 'v4',
    provider: 'fake',
    modelId: 'fake',
    supportedUrls: {},
    async doStream() {
      return {
        stream: new ReadableStream({
          start(c) {
            c.enqueue({type: 'text-start', id: 't'});
            c.enqueue({type: 'text-delta', id: 't', delta: 'done'});
            c.enqueue({type: 'text-end', id: 't'});
            c.enqueue({
              type: 'finish',
              finishReason: {unified: 'stop', raw: 'stop'},
              usage: {inputTokens: {total: 10}, outputTokens: {total: 5}},
            });

            c.close();
          },
        }),
      };
    },
  };

  host.context.runtime = () =>
    ({
      model,
      sandbox: new LocalSandbox({root: data, isolation: 'none'}),
      inputs: {image: true, pdf: false},
    }) as never;

  try {
    const client = connectInMemory(
      host.dispatcher(() => ({}) as never),
      host.events,
    );

    await client.invoke('createWorkspace', {
      name: 'demo',
      sources: [{kind: 'folder', path: data}],
    });

    const trial = host.context.scriptTrial;
    assert.ok(trial);

    const turn = async () => {
      const start = events.length;
      await client.invoke('sendMessage', {text: 'hello', attachments: []});

      for (let i = 0; i < 250; i++) {
        const turn = events
          .slice(start)
          .find(e => e.event === 'turn_completed');

        if (turn) return turn.properties.script_runtime_offered;
        await new Promise(r => setTimeout(r, 20));
      }

      throw new Error('turn timed out');
    };

    assert.equal(await turn(), 'javascript');
    resolve('luau');
    await trial.refresh();
    assert.equal(
      events.filter(e => e.event === '$feature_flag_called').length,
      0,
    );

    assert.equal(await turn(), 'luau');
    trial.reset();
    adapter.evaluateFlag = async () => false;
    await trial.refresh();
    assert.equal(await turn(), 'javascript');
    trial.reset();
    adapter.evaluateFlag = async () => 'luau';
    await trial.refresh();
    assert.equal(await turn(), 'luau');
    const assignment = trial.assignment();
    assert.ok(assignment);
    for (let i = 0; i < 3; i++) trial.record(assignment, 'luau', true);
    assert.equal(await turn(), 'javascript');
    assert.equal(
      events.filter(e => e.event === '$feature_flag_called').length,
      1,
    );

    assert.deepEqual(
      events
        .filter(e => e.event === 'script_runtime_trial_turn')
        .map(e => e.properties.fallback),
      [false, false, true],
    );

    assert.equal(host.context.settings.scriptRuntime, undefined);
    await client.invoke('updateSettings', {scriptRuntime: 'luau'});
    assert.equal(await turn(), 'luau');
    assert.equal(
      events.filter(e => e.event === 'script_runtime_trial_turn').length,
      3,
    );
  } finally {
    await host.dispose();
  }
});
