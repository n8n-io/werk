import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

import type {VoiceAppSnapshot} from '../src/renderer/src/features/voice/voice-types.ts';

mock.module('../src/renderer/src/lib/host.ts', {
  exports: {
    host: {
      voiceRealtimeConnect: async () => {
        throw new Error('unexpected host.voiceRealtimeConnect');
      },
      voiceRealtimeSession: async () => {
        throw new Error('unexpected host.voiceRealtimeSession');
      },
    },
  },
});

async function loadClients() {
  const [{OpenAIRealtimeClient}, {XaiRealtimeClient}] = await Promise.all([
    import('../src/renderer/src/features/voice/realtime-client.ts'),
    import('../src/renderer/src/features/voice/ws-realtime-clients.ts'),
  ]);

  return {OpenAIRealtimeClient, XaiRealtimeClient};
}

function makeSnapshot(title: string): VoiceAppSnapshot {
  return {
    activeWorkspaceId: 'p1',
    activeProjectName: 'rokura',
    activeThreadId: 't1',
    activeThreadTitle: title,
    activeThreadRunning: false,
    activeView: 'conversation',
    sidebarOpen: true,
    panelOpen: false,
    panelTab: 'changes',
    modelId: 'm1',
    modelName: 'Claude',
    effort: 'medium',
    pendingApproval: null,
    projects: [{id: 'p1', name: 'rokura'}],
    threads: [],
    bots: [],
    models: [],
  };
}

function makeCallbacks() {
  const errors: string[] = [];
  const statuses: string[] = [];
  const cb = {
    onStatus: (s: string) => statuses.push(s),
    onLevel: () => {},
    onTranscript: () => {},
    onAssistantText: () => {},
    onToolCall: async () => ({ok: true, summary: 'ok'}),
    onModel: () => {},
    onError: (msg: string) => errors.push(msg),
    onClosed: () => {},
  };

  return {cb, errors, statuses};
}

test('OpenAIRealtimeClient.connect suppresses late error after disconnect()', async t => {
  let rejectMic!: (err: Error) => void;
  const origNavigator = globalThis.navigator;

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      mediaDevices: {
        getUserMedia: () =>
          new Promise((_resolve, reject) => {
            rejectMic = reject;
          }),
      },
    },
  });

  t.after(() => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: origNavigator,
    });
  });

  const {OpenAIRealtimeClient} = await loadClients();
  const {cb, errors} = makeCallbacks();
  const client = new OpenAIRealtimeClient(cb);

  const connectPromise = client.connect({
    snapshot: makeSnapshot('Thread A'),
    mode: 'vad',
    spokenReplies: false,
  });

  client.disconnect();
  rejectMic(new Error('late microphone failure'));

  await connectPromise;
  assert.deepEqual(errors, []);
});

test('XaiRealtimeClient.updateSnapshot defers session.update during in-flight response and flushes on response.done', async () => {
  const {XaiRealtimeClient} = await loadClients();
  const {cb} = makeCallbacks();
  const client = new XaiRealtimeClient(cb);
  const sent: Array<Record<string, unknown>> = [];

  const fakeWs = {
    readyState: 1,
    send: (raw: string) => {
      sent.push(JSON.parse(raw) as Record<string, unknown>);
    },
  };

  const origWebSocket = globalThis.WebSocket;
  (globalThis as unknown as {WebSocket: {OPEN: number}}).WebSocket = {
    OPEN: 1,
  };

  try {
    const internal = client as unknown as {
      ws: typeof fakeWs;
      closed: boolean;
      responseInFlight: boolean;
      handleEvent: (ev: Record<string, unknown>) => void;
    };

    internal.ws = fakeWs;
    internal.closed = false;
    internal.responseInFlight = true;

    client.updateSnapshot(makeSnapshot('Updated title while responding'));
    assert.equal(sent.length, 0);

    internal.handleEvent({type: 'response.done'});

    const updates = sent.filter(m => m.type === 'session.update');
    assert.equal(updates.length, 1);
    const session = updates[0]?.session as {instructions?: string} | undefined;
    assert.ok(
      session?.instructions?.includes('Updated title while responding'),
    );
  } finally {
    (globalThis as unknown as {WebSocket: typeof origWebSocket}).WebSocket =
      origWebSocket;
  }
});
