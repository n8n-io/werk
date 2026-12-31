import assert from 'node:assert/strict';
import {mock, test} from 'node:test';

import type {VoiceSpeakResult} from '@n8n-werk/protocol/host-api/ipc';

import type {VoiceAppSnapshot} from '../src/renderer/src/features/voice/voice-types.ts';

// The clients use the page's timers.
Object.assign(globalThis, {window: globalThis});

const speaking: {
  start: (input: {text: string}) => Promise<VoiceSpeakResult>;
  more: (input: {id: string; stop?: boolean}) => Promise<VoiceSpeakResult>;
} = {
  start: async () => ({audio: '', id: null}),
  more: async () => ({audio: '', id: null}),
};

mock.module('../src/renderer/src/lib/host.ts', {
  exports: {
    local: () => null,
    host: {
      voiceSpeak: (input: {text: string}) => speaking.start(input),
      voiceSpeakMore: (input: {id: string; stop?: boolean}) =>
        speaking.more(input),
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

test('a bot made during a session is listened for by name, with the other recognition settings kept', async () => {
  const {TurnVoiceClient} =
    await import('../src/renderer/src/features/voice/turn-voice-client.ts');

  const client = new TurnVoiceClient(makeCallbacks().cb);
  const sent: Record<string, unknown>[] = [];

  const internal = client as unknown as {
    sendJson: (message: Record<string, unknown>) => void;
    handleEvent: (event: Record<string, unknown>) => void;
  };

  internal.sendJson = message => sent.push(message);
  const before = makeSnapshot('Thread A');

  const made: VoiceAppSnapshot = {
    ...before,
    bots: [{id: 'b', name: 'Standup', threadId: 'bt', status: 'idle'}],
  };

  client.updateSnapshot(before);
  assert.equal(sent.length, 0, 'nothing to update before the session is there');

  internal.handleEvent({
    type: 'session.created',
    session: {
      audio: {
        input: {
          transcription: {
            model: 'gpt-transcribe',
            prompt: 'Commands',
            language: null,
            languages: ['en'],
          },
        },
      },
    },
  });

  client.updateSnapshot(made);
  client.updateSnapshot(made);

  const inputs = sent.map(
    m =>
      (
        m.session as {
          audio: {input: {transcription: Record<string, unknown>}};
        }
      ).audio.input.transcription,
  );

  const last = inputs.at(-1) ?? {};
  assert.equal(inputs.length, 2, 'the same names are not sent again');
  assert.ok((last.keywords as string[]).includes('Standup'));

  assert.deepEqual(
    {...last, keywords: undefined},
    {
      model: 'gpt-transcribe',
      prompt: 'Commands',
      languages: ['en'],
      keywords: undefined,
    },
  );
});

/** A client whose speaker and connection are watched instead of used. */
async function talker() {
  const {TurnVoiceClient} =
    await import('../src/renderer/src/features/voice/turn-voice-client.ts');

  const {cb, statuses} = makeCallbacks();
  const client = new TurnVoiceClient(cb);
  const played: number[] = [];
  const sent: string[] = [];
  let left = 0;

  const internal = client as unknown as {
    spokenReplies: boolean;
    mode: 'vad' | 'ptt';
    snapshot: VoiceAppSnapshot;
    audio: Record<string, unknown>;
    ws: {readyState: number; close: () => void} | null;
    turns: {speechStarted: () => void; speechEnded: () => void} | null;
    speak: (text: string) => Promise<void>;
    open: () => Promise<void>;
    append: (pcm: Uint8Array) => void;
    sendAudio: (pcm: Uint8Array) => void;
    sendJson: (message: {type: string}) => void;
    handleEvent: (event: Record<string, unknown>) => void;
  };

  internal.spokenReplies = true;
  internal.snapshot = makeSnapshot('Thread A');

  Object.assign(internal.audio, {
    playPcm16: (bytes: Uint8Array) => {
      played.push(bytes.length);
      left += 100;
    },
    remainingPlaybackMs: () => left,
    clearPlayback: () => {
      left = 0;
    },
  });

  internal.sendJson = message => {
    if (internal.ws) sent.push(message.type.replace('input_audio_buffer.', ''));
  };

  return {client, internal, played, sent, statuses};
}

const sound = (bytes: number) => Buffer.alloc(bytes).toString('base64');
const soon = () => new Promise(resolve => setTimeout(resolve, 5));

test('a reply starts to play before all of it is made', async () => {
  const {internal, played, statuses} = await talker();

  let finish: (piece: VoiceSpeakResult) => void = () => {};

  speaking.start = async () => ({audio: sound(400), id: 's'});

  speaking.more = () =>
    new Promise(resolve => {
      finish = resolve;
    });

  const spoken = internal.speak('Three threads need you.');
  await soon();
  assert.deepEqual(played, [400], 'the first piece plays right away');
  assert.equal(statuses.at(-1), 'speaking');

  finish({audio: sound(200), id: 's'});
  await soon();
  finish({audio: sound(100), id: null});
  await spoken;
  assert.deepEqual(played, [400, 200, 100]);
});

test('talking over a reply, or turning replies off, ends it and what is still being made', async () => {
  for (const quiet of ['talk', 'setting'] as const) {
    const {client, internal, played, statuses} = await talker();
    const stopped: string[] = [];

    let finish: (piece: VoiceSpeakResult) => void = () => {};

    speaking.start = async () => ({audio: sound(400), id: 's'});

    speaking.more = input => {
      if (input.stop) {
        stopped.push(input.id);

        return Promise.resolve({audio: '', id: null});
      }

      return new Promise(resolve => {
        finish = resolve;
      });
    };

    const spoken = internal.speak('Three threads need you.');
    await soon();

    if (quiet === 'setting') {
      client.setSpokenReplies(false);
      assert.equal(statuses.at(-1), 'listening', 'it does not look busy');
    } else {
      internal.handleEvent({
        type: 'conversation.item.input_audio_transcription.completed',
        item_id: 'i',
        transcript: 'Open settings',
      });
    }

    finish({audio: sound(200), id: 's'});
    await spoken;
    assert.deepEqual(played, [400]);
    assert.deepEqual(stopped, ['s']);
  }
});

test('letting go of push-to-talk and pressing it again at once is one recording', async () => {
  const {client, internal, sent} = await talker();
  const heard: string[] = [];
  let microphone = false;
  internal.mode = 'ptt';

  internal.audio.setCaptureEnabled = (on: boolean) => {
    microphone = on;
  };

  internal.ws = {readyState: 1, close: () => {}};

  internal.turns = {
    speechStarted: () => heard.push('started'),
    speechEnded: () => heard.push('ended'),
  };

  client.pttStart();
  internal.sendAudio(new Uint8Array(100));
  client.pttEnd();
  await soon();
  // The connection was made just now, while nobody held the key.
  microphone = false;
  client.pttStart();
  assert.ok(microphone, 'it hears the rest');
  internal.sendAudio(new Uint8Array(100));
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.deepEqual(sent, ['clear', 'append', 'append'], 'nothing was cut off');
  client.pttEnd();
  await new Promise(resolve => setTimeout(resolve, 260));
  assert.deepEqual(sent, ['clear', 'append', 'append', 'commit']);
  assert.deepEqual(heard, ['started', 'ended'], 'one answer is waited for');
});

test('push-to-talk let go of while the connection was down is still written down', async t => {
  const {client, internal, sent} = await talker();
  internal.mode = 'ptt';

  internal.audio.setCaptureEnabled = () => {};

  const opened: {onopen?: () => void}[] = [];
  const origin = globalThis.WebSocket;
  t.after(() => {
    globalThis.WebSocket = origin;
  });

  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    onopen?: () => void;
    constructor() {
      opened.push(this);
    }

    close() {}
  } as unknown as typeof WebSocket;

  const {host} = await import('../src/renderer/src/lib/host.ts');
  t.mock.method(host, 'voiceRealtimeSession', async () => ({
    wsUrl: 'wss://example.test',
    protocols: [],
  }));

  const reconnect = async () => {
    const done = internal.open();
    await soon();
    opened.at(-1)?.onopen?.();
    await done;
  };

  await reconnect();
  client.pttStart();
  internal.sendAudio(new Uint8Array(100));
  internal.ws = null;
  internal.sendAudio(new Uint8Array(100));
  client.pttEnd();
  await new Promise(resolve => setTimeout(resolve, 260));
  sent.length = 0;
  await reconnect();
  assert.deepEqual(sent, ['append', 'append', 'commit']);

  // Written down now, so the next connection has nothing left to ask for.
  internal.handleEvent({type: 'input_audio_buffer.committed', item_id: 'i'});
  internal.handleEvent({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'i',
    transcript: '',
  });

  sent.length = 0;
  await reconnect();
  assert.deepEqual(sent, []);
});

test('a connection that never comes back ends voice once, with a reason', async t => {
  const {TurnVoiceClient} =
    await import('../src/renderer/src/features/voice/turn-voice-client.ts');

  const {cb, errors} = makeCallbacks();
  let closed = 0;
  let tries = 0;

  const internal = new TurnVoiceClient({
    ...cb,
    onClosed: () => {
      closed += 1;
    },
  }) as unknown as {
    open: () => Promise<void>;
    reopen: () => void;
    unheard: unknown[];
  };

  internal.unheard = [{}];

  internal.open = async () => {
    tries += 1;
    throw new Error('offline');
  };

  t.mock.timers.enable({apis: ['setTimeout']});
  internal.reopen();

  for (let i = 0; i < 12; i++) {
    t.mock.timers.tick(5000);
    await Promise.resolve();
    await Promise.resolve();
  }

  assert.equal(tries, 5);
  assert.equal(errors.length, 1);
  assert.match(errors[0] ?? '', /connection dropped/);
  assert.equal(closed, 1);
  assert.deepEqual(internal.unheard, [], 'nothing is kept to be sent later');
});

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
