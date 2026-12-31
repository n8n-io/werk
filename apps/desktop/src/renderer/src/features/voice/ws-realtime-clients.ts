import {host} from '../../lib/host';
import {
  startAnalyserLevelMeter,
  type RealtimeClientCallbacks,
} from './realtime-client';
import {
  buildVoiceContextUpdate,
  buildVoiceInstructions,
  VOICE_TOOLS,
} from './voice-tools';
import type {VoiceAppSnapshot, VoiceMode} from './voice-types';

export interface VoiceRealtimeConnectOpts {
  snapshot: VoiceAppSnapshot;
  mode: VoiceMode;
  spokenReplies: boolean;
  model?: string;
  voice?: string;
  /** The app as it is at this moment, also in the middle of a request. */
  liveSnapshot?: () => VoiceAppSnapshot;
}

export interface VoiceRealtimeClient {
  connect: (opts: VoiceRealtimeConnectOpts) => Promise<void>;
  updateSnapshot: (snapshot: VoiceAppSnapshot) => void;
  setMode: (mode: VoiceMode, snapshot: VoiceAppSnapshot) => void;
  setMuted: (muted: boolean) => void;
  setSpokenReplies: (enabled: boolean, snapshot: VoiceAppSnapshot) => void;
  pttStart: () => void;
  pttEnd: () => void;
  /** Marks the last recorded request as gone wrong, for clients that record. */
  markWrong?: () => void;
  disconnectAfterResponse: (fallbackMs?: number) => void;
  disconnect: (keepError?: boolean) => void;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;

  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }

  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);

  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }

  return bytes;
}

function downsampleToPcm16(
  input: Float32Array,
  fromRate: number,
  toRate: number,
): Uint8Array {
  const ratio = fromRate / toRate;
  const outLen = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLen);

  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;

    for (let j = start; j < end; j++) {
      sum += input[j] ?? 0;
      count++;
    }

    const sample = count > 0 ? sum / count : (input[start] ?? 0);
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }

  return new Uint8Array(out.buffer);
}

/** Shared PCM16 audio capture + scheduled playback + level meter for WebSocket realtime voice clients. */
class PcmAudioBridge {
  private stream: MediaStream | null = null;
  private captureCtx: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private processorNode: ScriptProcessorNode | null = null;
  private playbackCtx: AudioContext | null = null;
  private nextPlayTime = 0;
  private activeSources = new Set<AudioBufferSourceNode>();
  private stopMeter: (() => void) | null = null;
  private enabled = true;
  private playbackEnabled = false;
  private stopped = false;
  private startGen = 0;

  async start(opts: {
    targetSampleRate: number;
    onChunk: (pcm16Bytes: Uint8Array) => void;
    onLevel: (level: number) => void;
  }): Promise<void> {
    const gen = ++this.startGen;
    this.stopped = false;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    if (this.stopped || this.startGen !== gen) {
      for (const track of stream.getTracks()) track.stop();

      return;
    }

    this.stream = stream;

    const captureCtx = new AudioContext();
    this.captureCtx = captureCtx;

    if (captureCtx.state === 'suspended') {
      await captureCtx.resume().catch(() => {});
    }

    if (this.stopped || this.startGen !== gen) {
      for (const track of stream.getTracks()) track.stop();
      void captureCtx.close().catch(() => {});

      if (this.stream === stream) this.stream = null;
      if (this.captureCtx === captureCtx) this.captureCtx = null;

      return;
    }

    const source = captureCtx.createMediaStreamSource(stream);
    this.sourceNode = source;

    const analyser = captureCtx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.7;
    source.connect(analyser);

    const processor = captureCtx.createScriptProcessor(4096, 1, 1);
    this.processorNode = processor;
    const silentGain = captureCtx.createGain();
    silentGain.gain.value = 0;

    processor.onaudioprocess = e => {
      if (!this.enabled || this.stopped) return;
      const channel = e.inputBuffer.getChannelData(0);
      const pcm = downsampleToPcm16(
        channel,
        captureCtx.sampleRate,
        opts.targetSampleRate,
      );

      opts.onChunk(pcm);
    };

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(captureCtx.destination);

    this.stopMeter = startAnalyserLevelMeter(
      analyser,
      () => this.enabled && !this.stopped,
      opts.onLevel,
      3.5,
    );
  }

  setCaptureEnabled(enabled: boolean): void {
    this.enabled = enabled;

    if (this.stream) {
      for (const track of this.stream.getAudioTracks()) {
        track.enabled = enabled;
      }
    }
  }

  setPlaybackEnabled(enabled: boolean): void {
    this.playbackEnabled = enabled;
    if (!enabled) this.clearPlayback();
  }

  /** `leadMs` is kept in hand when it starts or ran dry, for audio that arrives while it plays. */
  playPcm16(bytes: Uint8Array, sampleRate = 24000, leadMs = 10): void {
    if (!this.playbackEnabled || this.stopped || bytes.byteLength < 2) return;

    if (!this.playbackCtx) {
      this.playbackCtx = new AudioContext({sampleRate});
      this.nextPlayTime = this.playbackCtx.currentTime;
    }

    const ctx = this.playbackCtx;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});

    const samples = Math.floor(bytes.byteLength / 2);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const buffer = ctx.createBuffer(1, samples, sampleRate);
    const channel = buffer.getChannelData(0);

    for (let i = 0; i < samples; i++) {
      channel[i] = view.getInt16(i * 2, true) / 0x8000;
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const startAt =
      this.nextPlayTime > ctx.currentTime
        ? this.nextPlayTime
        : ctx.currentTime + leadMs / 1000;

    this.nextPlayTime = startAt + buffer.duration;
    this.activeSources.add(src);

    src.onended = () => {
      this.activeSources.delete(src);
    };

    src.start(startAt);
  }

  /** Approximate milliseconds until all queued playback audio finishes. */
  remainingPlaybackMs(): number {
    if (
      !this.playbackEnabled ||
      !this.playbackCtx ||
      this.activeSources.size === 0
    ) {
      return 0;
    }

    return Math.max(
      0,
      Math.ceil((this.nextPlayTime - this.playbackCtx.currentTime) * 1000),
    );
  }

  clearPlayback(): void {
    for (const src of this.activeSources) {
      try {
        src.stop();
      } catch {
        // Already stopped.
      }
    }

    this.activeSources.clear();

    if (this.playbackCtx) {
      this.nextPlayTime = this.playbackCtx.currentTime;
    }
  }

  stop(): void {
    this.startGen += 1;
    this.stopped = true;
    this.stopMeter?.();
    this.stopMeter = null;

    this.clearPlayback();

    try {
      this.processorNode?.disconnect();
      this.sourceNode?.disconnect();
    } catch {
      // Already disconnected.
    }

    this.processorNode = null;
    this.sourceNode = null;

    if (this.captureCtx) {
      void this.captureCtx.close().catch(() => {});
      this.captureCtx = null;
    }

    if (this.playbackCtx) {
      void this.playbackCtx.close().catch(() => {});
      this.playbackCtx = null;
    }

    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }
  }
}

/** Shared WebSocket + PCM audio lifecycle for the voice clients that send their own audio. */
export abstract class BaseWsRealtimeClient implements VoiceRealtimeClient {
  protected ws: WebSocket | null = null;
  protected audio = new PcmAudioBridge();
  protected mode: VoiceMode = 'vad';
  protected muted = false;
  protected pttHeld = false;
  protected spokenReplies = false;
  protected closed = false;
  protected closeAfterResponse = false;
  protected closeTimer: number | null = null;
  protected drainTimer: number | null = null;
  protected currentTranscript = '';
  protected currentAssistantText = '';

  constructor(protected readonly cb: RealtimeClientCallbacks) {}

  abstract connect(opts: VoiceRealtimeConnectOpts): Promise<void>;
  abstract updateSnapshot(snapshot: VoiceAppSnapshot): void;
  abstract setMode(mode: VoiceMode, snapshot: VoiceAppSnapshot): void;
  abstract setSpokenReplies(enabled: boolean, snapshot: VoiceAppSnapshot): void;
  abstract pttStart(): void;
  abstract pttEnd(): void;

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncCaptureEnabled();
  }

  disconnectAfterResponse(fallbackMs = 2400): void {
    if (this.closed) return;
    this.closeAfterResponse = true;
    if (this.closeTimer !== null) window.clearTimeout(this.closeTimer);
    this.closeTimer = window.setTimeout(() => {
      this.disconnect();
    }, fallbackMs);
  }

  disconnect(keepError = false): void {
    if (this.closed) return;
    this.closed = true;

    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }

    if (this.drainTimer !== null) {
      window.clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }

    this.audio.stop();

    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore close error.
      }

      this.ws = null;
    }

    this.cb.onLevel(0);
    if (!keepError) this.cb.onStatus('idle');
    this.cb.onClosed();
  }

  protected syncCaptureEnabled(): void {
    const canCapture = !this.muted && (this.mode === 'vad' || this.pttHeld);
    this.audio.setCaptureEnabled(canCapture);
  }

  protected sendJson(payload: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(JSON.stringify(payload));
      } catch {
        // Ignore send errors on closing socket.
      }
    }
  }

  protected clearDrainTimer(): void {
    if (this.drainTimer !== null) {
      window.clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
  }

  /** Wait for queued PCM audio to finish playing before returning to listening or closing. */
  protected finishTurn(): void {
    this.clearDrainTimer();
    const remaining = this.audio.remainingPlaybackMs();

    const complete = () => {
      this.drainTimer = null;
      if (this.closed) return;
      this.cb.onStatus('listening');

      if (this.closeAfterResponse) {
        if (this.closeTimer !== null) window.clearTimeout(this.closeTimer);
        this.closeTimer = window.setTimeout(
          () => this.disconnect(),
          this.spokenReplies ? 250 : 180,
        );
      }
    };

    if (remaining > 20) {
      this.drainTimer = window.setTimeout(complete, remaining + 40);
    } else {
      complete();
    }
  }
}

/** Convert JSON Schema types to Gemini FunctionDeclaration uppercase types. */
function toGeminiSchema(
  schema: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const [k, v] of Object.entries(schema)) {
    if (k === 'additionalProperties') continue;

    if (k === 'type' && typeof v === 'string') {
      out.type = v.toUpperCase();
    } else if (k === 'properties' && v && typeof v === 'object') {
      const props: Record<string, unknown> = {};

      for (const [pk, pv] of Object.entries(v as Record<string, unknown>)) {
        props[pk] =
          pv && typeof pv === 'object'
            ? toGeminiSchema(pv as Record<string, unknown>)
            : pv;
      }

      out.properties = props;
    } else if (k === 'items' && v && typeof v === 'object') {
      const converted = toGeminiSchema(v as Record<string, unknown>);
      out.items =
        typeof converted.type === 'string'
          ? converted
          : {...converted, type: 'STRING'};
    } else {
      out[k] = v;
    }
  }

  return out;
}

/** Google Gemini Live API client (BidiGenerateContent over WebSocket). */
export class GeminiLiveClient extends BaseWsRealtimeClient {
  private setupComplete = false;
  private userSpeaking = false;
  private cancelledToolIds = new Set<string>();
  private lastSnapshotSummary = '';
  private lastConnectOpts: VoiceRealtimeConnectOpts | null = null;
  private connectGen = 0;

  override disconnect(keepError = false): void {
    this.connectGen += 1;
    this.userSpeaking = false;
    super.disconnect(keepError);
  }

  async connect(opts: VoiceRealtimeConnectOpts): Promise<void> {
    await this.connectInternal(opts, false);
  }

  private async connectInternal(
    opts: VoiceRealtimeConnectOpts,
    preserveMuted: boolean,
  ): Promise<void> {
    const gen = ++this.connectGen;
    this.lastConnectOpts = opts;
    this.closed = false;
    this.setupComplete = false;
    this.cancelledToolIds.clear();
    this.mode = opts.mode;
    this.spokenReplies = opts.spokenReplies;
    if (!preserveMuted) this.muted = false;
    this.pttHeld = false;
    this.cb.onStatus('connecting');

    try {
      const session = await host.voiceRealtimeSession({
        provider: 'google',
        model: opts.model,
      });

      if (this.closed || this.connectGen !== gen) return;

      this.cb.onModel(session.model);
      this.audio.setPlaybackEnabled(this.spokenReplies);
      this.syncCaptureEnabled();

      await this.audio.start({
        targetSampleRate: 16000,
        onLevel: level => {
          this.cb.onLevel(level);

          if (
            this.mode === 'vad' &&
            !this.muted &&
            !this.userSpeaking &&
            this.setupComplete &&
            level > 0.08
          ) {
            this.userSpeaking = true;
            this.cb.onSpeechStart?.();
          }
        },
        onChunk: pcm => {
          if (
            this.connectGen !== gen ||
            !this.setupComplete ||
            this.ws?.readyState !== WebSocket.OPEN
          )
            return;
          this.sendJson({
            realtimeInput: {
              mediaChunks: [
                {
                  mimeType: 'audio/pcm;rate=16000',
                  data: bytesToBase64(pcm),
                },
              ],
            },
          });
        },
      });

      if (this.closed || this.connectGen !== gen) {
        if (this.closed) this.audio.stop();

        return;
      }

      this.syncCaptureEnabled();

      const ws = new WebSocket(session.wsUrl);
      this.ws = ws;

      ws.onopen = () => {
        if (this.closed || this.connectGen !== gen || this.ws !== ws) return;
        const instructions = buildVoiceInstructions(
          opts.snapshot,
          this.spokenReplies,
        );

        this.lastSnapshotSummary = buildVoiceContextUpdate(opts.snapshot);
        const functionDeclarations = VOICE_TOOLS.map(t => {
          const rawParams = t.parameters as Record<string, unknown>;
          const rawProps = rawParams.properties as
            | Record<string, unknown>
            | undefined;

          const hasProps = Boolean(rawProps && Object.keys(rawProps).length);

          return hasProps
            ? {
                name: t.name,
                description: t.description,
                parameters: toGeminiSchema(rawParams),
              }
            : {
                name: t.name,
                description: t.description,
              };
        });

        // Always request AUDIO modality + transcription so toggling spokenReplies mid-session
        // can mute/unmute local playback without reconnecting.
        this.sendJson({
          setup: {
            model: session.model.startsWith('models/')
              ? session.model
              : 'models/' + session.model,
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: opts.voice ?? 'Puck',
                  },
                },
              },
            },
            realtimeInputConfig: {
              automaticActivityDetection: {
                disabled: this.mode === 'ptt',
              },
            },
            systemInstruction: {
              parts: [{text: instructions}],
            },
            tools: [{functionDeclarations}],
            contextWindowCompression: {
              slidingWindow: {},
            },
            inputAudioTranscription: {},
            outputAudioTranscription: {},
          },
        });
      };

      ws.onmessage = async ev => {
        if (this.closed || this.connectGen !== gen || this.ws !== ws) return;

        try {
          const text =
            typeof ev.data === 'string'
              ? ev.data
              : ev.data instanceof Blob
                ? await ev.data.text()
                : '';

          if (!text || this.closed || this.connectGen !== gen || this.ws !== ws)
            return;
          const msg = JSON.parse(text) as Record<string, unknown>;
          this.handleServerMessage(msg);
        } catch {
          // Ignore malformed frame.
        }
      };

      ws.onerror = () => {
        if (this.closed || this.connectGen !== gen || this.ws !== ws) return;
        this.cb.onError('Gemini Live WebSocket connection failed.');
        this.disconnect(true);
      };

      ws.onclose = ev => {
        if (this.closed || this.connectGen !== gen || this.ws !== ws) return;
        const hadError = !this.setupComplete && Boolean(ev.reason);

        if (hadError) {
          this.cb.onError(ev.reason);
        }

        this.disconnect(hadError);
      };
    } catch (err) {
      if (this.closed || this.connectGen !== gen) return;
      const message =
        err instanceof Error ? err.message : 'Could not start Gemini Live.';

      this.cb.onError(message);
      this.disconnect(true);
    }
  }

  updateSnapshot(snapshot: VoiceAppSnapshot): void {
    if (this.lastConnectOpts) {
      this.lastConnectOpts = {...this.lastConnectOpts, snapshot};
    }

    if (!this.setupComplete || this.closed) return;
    const summary = buildVoiceContextUpdate(snapshot);
    if (summary === this.lastSnapshotSummary) return;
    this.lastSnapshotSummary = summary;
    this.sendJson({
      clientContent: {
        turns: [{role: 'user', parts: [{text: summary}]}],
        turnComplete: false,
      },
    });
  }

  setMode(mode: VoiceMode, snapshot?: VoiceAppSnapshot): void {
    const prevMode = this.mode;
    this.mode = mode;
    this.pttHeld = false;

    if (snapshot && this.lastConnectOpts) {
      this.lastConnectOpts = {...this.lastConnectOpts, snapshot};
    }

    if (prevMode === mode || !this.lastConnectOpts || this.closed) {
      this.syncCaptureEnabled();

      return;
    }

    // Gemini Live fixes automaticActivityDetection in the initial setup frame,
    // so switching between Live and Push-to-Talk reconnects with the new setting.
    const prevWs = this.ws;
    this.ws = null;

    if (prevWs) {
      prevWs.onopen = null;
      prevWs.onmessage = null;
      prevWs.onerror = null;
      prevWs.onclose = null;

      try {
        prevWs.close();
      } catch {
        // Ignore close errors during mode reconnect.
      }
    }

    this.clearDrainTimer();
    this.audio.stop();
    const nextOpts: VoiceRealtimeConnectOpts = {
      ...this.lastConnectOpts,
      mode,
      spokenReplies: this.spokenReplies,
      snapshot: snapshot ?? this.lastConnectOpts.snapshot,
    };

    void this.connectInternal(nextOpts, true);
  }

  setSpokenReplies(enabled: boolean, snapshot: VoiceAppSnapshot): void {
    this.spokenReplies = enabled;
    this.audio.setPlaybackEnabled(enabled);

    if (this.lastConnectOpts) {
      this.lastConnectOpts = {
        ...this.lastConnectOpts,
        spokenReplies: enabled,
        snapshot,
      };
    }

    if (!enabled) {
      this.clearDrainTimer();
      this.cb.onStatus('listening');
    }

    if (this.setupComplete && !this.closed) {
      this.sendJson({
        clientContent: {
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: enabled
                    ? '[Voice mode updated] Spoken replies are now ON: speak briskly and keep replies snappy (2 to 6 words for routine actions, no preamble).'
                    : '[Voice mode updated] Spoken replies are now OFF (silent HUD mode): do not speak or write conversational preambles. Output only 2 to 5 word status confirmations.',
                },
              ],
            },
          ],
          turnComplete: false,
        },
      });
    }
  }

  pttStart(): void {
    if (this.mode !== 'ptt' || this.muted || this.closed) return;
    this.pttHeld = true;
    this.clearDrainTimer();
    this.audio.clearPlayback();
    this.syncCaptureEnabled();
    this.sendJson({realtimeInput: {activityStart: {}}});
    this.cb.onStatus('listening');
  }

  pttEnd(): void {
    if (this.mode !== 'ptt' || !this.pttHeld || this.closed) return;
    this.pttHeld = false;
    this.syncCaptureEnabled();
    this.sendJson({realtimeInput: {activityEnd: {}}});
    this.cb.onStatus('thinking');
  }

  private handleServerMessage(msg: Record<string, unknown>): void {
    if ('setupComplete' in msg) {
      this.setupComplete = true;
      this.cb.onStatus('listening');

      return;
    }

    const cancellation = msg.toolCallCancellation as
      | {ids?: string[]}
      | undefined;

    if (cancellation?.ids?.length) {
      for (const id of cancellation.ids) this.cancelledToolIds.add(id);

      return;
    }

    const toolCall = msg.toolCall as
      | {
          functionCalls?: Array<{
            id?: string;
            name?: string;
            args?: Record<string, unknown>;
          }>;
        }
      | undefined;

    if (toolCall?.functionCalls?.length) {
      void this.handleToolCalls(toolCall.functionCalls);

      return;
    }

    const sc = msg.serverContent as
      | {
          interrupted?: boolean;
          turnComplete?: boolean;
          inputTranscription?: {text?: string};
          outputTranscription?: {text?: string};
          modelTurn?: {
            parts?: Array<{
              text?: string;
              inlineData?: {mimeType?: string; data?: string};
            }>;
          };
        }
      | undefined;

    if (!sc) return;

    if (sc.interrupted) {
      this.clearDrainTimer();
      this.audio.clearPlayback();
      this.cb.onStatus('listening');
    }

    if (sc.inputTranscription?.text) {
      if (!this.userSpeaking) {
        this.userSpeaking = true;
        this.cb.onSpeechStart?.();
      }

      this.currentTranscript += sc.inputTranscription.text;
      this.cb.onTranscript(this.currentTranscript.trim(), false);
    }

    if (sc.outputTranscription?.text) {
      this.currentAssistantText += sc.outputTranscription.text;
      this.cb.onAssistantText(this.currentAssistantText.trim());
    }

    if (sc.modelTurn?.parts) {
      for (const part of sc.modelTurn.parts) {
        if (part.text) {
          this.currentAssistantText += part.text;
          this.cb.onAssistantText(this.currentAssistantText.trim());
        }

        if (
          part.inlineData?.data &&
          part.inlineData.mimeType?.startsWith('audio/pcm')
        ) {
          this.clearDrainTimer();
          if (this.spokenReplies) this.cb.onStatus('speaking');
          this.audio.playPcm16(base64ToBytes(part.inlineData.data), 24000);
        }
      }
    }

    if (sc.turnComplete) {
      this.userSpeaking = false;

      if (this.currentTranscript.trim()) {
        this.cb.onTranscript(this.currentTranscript.trim(), true);
        this.currentTranscript = '';
      }

      this.currentAssistantText = '';
      this.cb.onTurnEnd?.();
      this.finishTurn();
    }
  }

  private async handleToolCalls(
    calls: Array<{id?: string; name?: string; args?: Record<string, unknown>}>,
  ): Promise<void> {
    this.currentAssistantText = '';
    this.cb.onAssistantText('');
    this.cb.onStatus('thinking');
    const responses: Array<{
      id?: string;
      name: string;
      response: Record<string, unknown>;
    }> = [];

    for (const call of calls) {
      if (this.closed) return;

      if (call.id && this.cancelledToolIds.has(call.id)) {
        this.cancelledToolIds.delete(call.id);
        continue;
      }

      const name = call.name ?? '';
      const args = call.args ?? {};
      this.cb.onToolStart?.(name, args);

      try {
        const result = await this.cb.onToolCall(name, args);
        if (this.closed) return;

        if (call.id && this.cancelledToolIds.has(call.id)) {
          this.cancelledToolIds.delete(call.id);
          continue;
        }

        responses.push({
          id: call.id,
          name,
          response: result as unknown as Record<string, unknown>,
        });
      } catch (err) {
        responses.push({
          id: call.id,
          name,
          response: {
            ok: false,
            summary: err instanceof Error ? err.message : 'Tool failed.',
          },
        });
      } finally {
        this.cb.onToolEnd?.();
      }
    }

    if (this.closed || responses.length === 0) return;

    this.sendJson({
      toolResponse: {
        functionResponses: responses,
      },
    });
  }
}

/** xAI Grok Voice client (OpenAI-Realtime-compatible WebSocket with ephemeral client secret). */
export class XaiRealtimeClient extends BaseWsRealtimeClient {
  private pendingSnapshot: VoiceAppSnapshot | null = null;
  private lastInstructions = '';
  private responseInFlight = false;
  private pendingToolOutputs = 0;
  private needsFollowupResponse = false;

  async connect(opts: VoiceRealtimeConnectOpts): Promise<void> {
    this.pendingSnapshot = null;
    this.closed = false;
    this.responseInFlight = false;
    this.pendingToolOutputs = 0;
    this.needsFollowupResponse = false;
    this.mode = opts.mode;
    this.spokenReplies = opts.spokenReplies;
    this.muted = false;
    this.pttHeld = false;
    this.cb.onStatus('connecting');

    try {
      const session = await host.voiceRealtimeSession({
        provider: 'xai',
        model: opts.model,
      });

      if (this.closed) return;

      this.cb.onModel(session.model);
      this.audio.setPlaybackEnabled(this.spokenReplies);

      await this.audio.start({
        targetSampleRate: 24000,
        onLevel: level => this.cb.onLevel(level),
        onChunk: pcm => {
          if (this.ws?.readyState !== WebSocket.OPEN) return;
          this.sendJson({
            type: 'input_audio_buffer.append',
            audio: bytesToBase64(pcm),
          });
        },
      });

      if (this.closed) {
        this.audio.stop();

        return;
      }

      this.syncCaptureEnabled();

      const ws = session.protocols?.length
        ? new WebSocket(session.wsUrl, session.protocols)
        : new WebSocket(session.wsUrl);

      this.ws = ws;

      ws.onopen = () => {
        if (this.closed) return;
        const instructions = buildVoiceInstructions(
          opts.snapshot,
          this.spokenReplies,
        );

        this.lastInstructions = instructions;
        this.sendJson({
          type: 'session.update',
          session: {
            voice: opts.voice ?? 'Ara',
            instructions,
            modalities: this.spokenReplies ? ['audio', 'text'] : ['text'],
            input_audio_format: 'pcm16',
            output_audio_format: 'pcm16',
            turn_detection: this.mode === 'vad' ? {type: 'server_vad'} : null,
            tools: VOICE_TOOLS,
            tool_choice: 'auto',
          },
        });

        this.cb.onStatus('listening');
      };

      ws.onmessage = ev => {
        if (this.closed || typeof ev.data !== 'string') return;

        try {
          const event = JSON.parse(ev.data) as Record<string, unknown>;
          this.handleEvent(event);
        } catch {
          // Ignore malformed event.
        }
      };

      ws.onerror = () => {
        if (this.closed) return;
        this.cb.onError('xAI Grok Voice WebSocket connection failed.');
        this.disconnect(true);
      };

      ws.onclose = ev => {
        if (this.closed) return;
        const hadError = Boolean(ev.reason);
        if (hadError) this.cb.onError(ev.reason);
        this.disconnect(hadError);
      };
    } catch (err) {
      if (this.closed) return;
      const message =
        err instanceof Error ? err.message : 'Could not start xAI Grok Voice.';

      this.cb.onError(message);
      this.disconnect(true);
    }
  }

  updateSnapshot(snapshot: VoiceAppSnapshot): void {
    if (this.responseInFlight || this.pendingToolOutputs > 0) {
      this.pendingSnapshot = snapshot;

      return;
    }

    this.pendingSnapshot = null;
    this.sendInstructionsUpdate(snapshot);
  }

  private sendInstructionsUpdate(snapshot: VoiceAppSnapshot): void {
    const instructions = buildVoiceInstructions(snapshot, this.spokenReplies);
    if (instructions === this.lastInstructions) return;
    this.lastInstructions = instructions;
    this.sendJson({
      type: 'session.update',
      session: {instructions},
    });
  }

  setMode(mode: VoiceMode): void {
    this.mode = mode;
    this.pttHeld = false;
    this.syncCaptureEnabled();
    this.sendJson({
      type: 'session.update',
      session: {
        turn_detection: mode === 'vad' ? {type: 'server_vad'} : null,
      },
    });
  }

  setSpokenReplies(enabled: boolean, snapshot: VoiceAppSnapshot): void {
    this.spokenReplies = enabled;
    this.audio.setPlaybackEnabled(enabled);

    if (!enabled) {
      this.clearDrainTimer();
      this.sendJson({type: 'output_audio_buffer.clear'});
      this.cb.onStatus(this.responseInFlight ? 'thinking' : 'listening');
    }

    const instructions = buildVoiceInstructions(snapshot, enabled);
    this.lastInstructions = instructions;
    this.sendJson({
      type: 'session.update',
      session: {
        modalities: enabled ? ['audio', 'text'] : ['text'],
        instructions,
      },
    });
  }

  pttStart(): void {
    if (this.mode !== 'ptt' || this.muted || this.closed) return;
    this.pttHeld = true;
    this.clearDrainTimer();
    this.audio.clearPlayback();

    if (this.responseInFlight) {
      this.sendJson({type: 'response.cancel'});
    }

    this.sendJson({type: 'input_audio_buffer.clear'});
    this.syncCaptureEnabled();
    this.cb.onStatus('listening');
  }

  pttEnd(): void {
    if (this.mode !== 'ptt' || !this.pttHeld || this.closed) return;
    this.pttHeld = false;
    this.syncCaptureEnabled();
    this.sendJson({type: 'input_audio_buffer.commit'});
    this.sendJson({type: 'response.create'});
    this.cb.onStatus('thinking');
  }

  private handleEvent(event: Record<string, unknown>): void {
    const type = typeof event.type === 'string' ? event.type : '';

    switch (type) {
      case 'input_audio_buffer.speech_started':
        this.cb.onSpeechStart?.(
          typeof event.item_id === 'string' ? event.item_id : undefined,
        );

        this.clearDrainTimer();
        this.audio.clearPlayback();

        if (this.responseInFlight) {
          this.sendJson({type: 'response.cancel'});
        }

        this.currentTranscript = '';
        this.cb.onStatus('listening');
        break;

      case 'input_audio_buffer.speech_stopped':
        this.cb.onStatus('thinking');
        break;

      case 'input_audio_buffer.committed':
        if (typeof event.item_id === 'string' && event.item_id) {
          this.cb.onInputItemCommitted?.(event.item_id);
        }

        break;

      case 'response.created':
        this.responseInFlight = true;
        this.currentAssistantText = '';
        break;

      case 'conversation.item.input_audio_transcription.delta':
        if (typeof event.delta === 'string') {
          this.currentTranscript += event.delta;
          this.cb.onTranscript(
            this.currentTranscript,
            false,
            typeof event.item_id === 'string' ? event.item_id : undefined,
          );
        }

        break;

      case 'conversation.item.input_audio_transcription.completed':
        if (typeof event.transcript === 'string') {
          this.currentTranscript = event.transcript.trim();
          this.cb.onTranscript(
            this.currentTranscript,
            true,
            typeof event.item_id === 'string' ? event.item_id : undefined,
          );
        }

        break;

      case 'response.audio.delta':
      case 'response.output_audio.delta':
        if (typeof event.delta === 'string') {
          this.clearDrainTimer();
          if (this.spokenReplies) this.cb.onStatus('speaking');
          this.audio.playPcm16(base64ToBytes(event.delta), 24000);
        }

        break;

      case 'response.audio_transcript.delta':
      case 'response.output_audio_transcript.delta':
      case 'response.text.delta':
      case 'response.output_text.delta':
        if (typeof event.delta === 'string') {
          this.currentAssistantText += event.delta;
          this.cb.onAssistantText(this.currentAssistantText);
        }

        break;

      case 'response.function_call_arguments.done':
        void this.handleFunctionCall(
          typeof event.call_id === 'string' ? event.call_id : '',
          typeof event.name === 'string' ? event.name : '',
          typeof event.arguments === 'string' ? event.arguments : '{}',
        );

        break;

      case 'response.done':
        this.responseInFlight = false;
        this.currentAssistantText = '';

        if (this.pendingToolOutputs > 0 || this.needsFollowupResponse) {
          if (this.pendingSnapshot) {
            const next = this.pendingSnapshot;
            this.pendingSnapshot = null;
            this.sendInstructionsUpdate(next);
          }

          this.flushFollowupIfReady();
        } else {
          this.cb.onTurnEnd?.();

          if (this.pendingSnapshot && !this.closed) {
            const next = this.pendingSnapshot;
            this.pendingSnapshot = null;
            this.sendInstructionsUpdate(next);
          }

          this.finishTurn();
        }

        break;

      case 'error': {
        const err = event.error as {message?: string} | undefined;
        const msg = err?.message;

        if (msg && /buffer.*small|empty/i.test(msg)) {
          this.cb.onTurnEnd?.();
          this.cb.onStatus('listening');
          break;
        }

        if (msg) {
          this.cb.onError(msg);
          this.disconnect(true);
        }

        break;
      }
    }
  }

  private async handleFunctionCall(
    callId: string,
    name: string,
    rawArgs: string,
  ): Promise<void> {
    let args: Record<string, unknown> = {};

    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      args = {};
    }

    this.pendingToolOutputs += 1;
    this.currentAssistantText = '';
    this.cb.onAssistantText('');
    this.cb.onStatus('thinking');
    this.cb.onToolStart?.(name, args);
    let output: Record<string, unknown>;

    try {
      output = (await this.cb.onToolCall(name, args)) as unknown as Record<
        string,
        unknown
      >;
    } catch (err) {
      output = {
        ok: false,
        summary: err instanceof Error ? err.message : 'Tool failed.',
      };
    } finally {
      this.cb.onToolEnd?.();
      this.pendingToolOutputs = Math.max(0, this.pendingToolOutputs - 1);
    }

    if (this.closed) return;

    this.sendJson({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(output),
      },
    });

    this.needsFollowupResponse = true;
    this.flushFollowupIfReady();
  }

  private flushFollowupIfReady(): void {
    if (
      this.closed ||
      !this.needsFollowupResponse ||
      this.responseInFlight ||
      this.pendingToolOutputs > 0
    ) {
      return;
    }

    if (this.pendingSnapshot) {
      const next = this.pendingSnapshot;
      this.pendingSnapshot = null;
      this.sendInstructionsUpdate(next);
    }

    this.needsFollowupResponse = false;
    this.responseInFlight = true;
    this.sendJson({type: 'response.create'});
  }
}
