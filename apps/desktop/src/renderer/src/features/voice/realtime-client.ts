import {host} from '../../lib/host';
import {buildVoiceInstructions, VOICE_TOOLS} from './voice-tools';
import type {
  VoiceAppSnapshot,
  VoiceMode,
  VoiceStatus,
  VoiceToolResult,
} from './voice-types';

export interface RealtimeClientCallbacks {
  onStatus: (status: VoiceStatus) => void;
  onLevel: (level: number) => void;
  onTranscript: (text: string, final: boolean, itemId?: string) => void;
  onAssistantText: (text: string) => void;
  onSpeechStart?: (itemId?: string) => void;
  onInputItemCommitted?: (itemId: string) => void;
  onTurnEnd?: () => void;
  onToolStart?: (name: string, args: Record<string, unknown>) => void;
  onToolCall: (
    name: string,
    args: Record<string, unknown>,
    /** False once the user stopped this one request. */
    active?: () => boolean,
  ) => Promise<VoiceToolResult>;
  onToolEnd?: () => void;
  onModel: (model: string) => void;
  onError: (message: string) => void;
  onClosed: () => void;
}

interface RealtimeServerEvent {
  type?: string;
  item_id?: string;
  delta?: string;
  transcript?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  error?: {message?: string; code?: string};
}

/** Runs a throttled (~20fps) RMS level meter on an AnalyserNode; returns a stop function. */
export function startAnalyserLevelMeter(
  analyser: AnalyserNode,
  isActive: () => boolean,
  onLevel: (level: number) => void,
  gain = 4,
): () => void {
  const data = new Uint8Array(analyser.frequencyBinCount);
  let raf = 0;
  let lastAt = 0;
  let stopped = false;

  const tick = (now: number) => {
    if (stopped) return;
    raf = requestAnimationFrame(tick);
    if (now - lastAt < 50) return;
    lastAt = now;

    if (!isActive()) {
      onLevel(0);

      return;
    }

    analyser.getByteTimeDomainData(data);
    let sum = 0;

    for (let i = 0; i < data.length; i++) {
      const v = (data[i]! - 128) / 128;
      sum += v * v;
    }

    const rms = Math.sqrt(sum / data.length);
    onLevel(Math.min(1, rms * gain));
  };

  raf = requestAnimationFrame(tick);

  return () => {
    stopped = true;
    if (raf) cancelAnimationFrame(raf);
  };
}

export class OpenAIRealtimeClient {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private stream: MediaStream | null = null;
  private audioEl: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private stopLevelMeter: (() => void) | null = null;

  private mode: VoiceMode = 'vad';
  private muted = false;
  private pttHeld = false;
  private spokenReplies = false;
  private voice = 'marin';
  private closed = false;

  private responseInFlight = false;
  private pendingToolOutputs = 0;
  private needsFollowupResponse = false;
  private closeAfterResponse = false;
  private closeTimer: number | null = null;
  private lastInstructions = '';
  private pendingSnapshot: VoiceAppSnapshot | null = null;
  private currentTranscript = '';
  private currentAssistantText = '';

  constructor(private readonly cb: RealtimeClientCallbacks) {}

  async connect(opts: {
    snapshot: VoiceAppSnapshot;
    mode: VoiceMode;
    spokenReplies: boolean;
    model?: string;
    voice?: string;
  }): Promise<void> {
    this.closed = false;
    this.mode = opts.mode;
    this.spokenReplies = opts.spokenReplies;
    this.voice = opts.voice ?? 'marin';
    this.muted = false;
    this.pttHeld = false;
    this.cb.onStatus('connecting');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (this.closed) {
        stream.getTracks().forEach(t => t.stop());

        return;
      }

      this.stream = stream;
      this.syncTrackEnabled();
      this.startMeter(stream);

      const pc = new RTCPeerConnection();
      this.pc = pc;

      const audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.muted = !this.spokenReplies;
      this.audioEl = audioEl;

      pc.ontrack = e => {
        if (this.audioEl && e.streams[0]) {
          this.audioEl.srcObject = e.streams[0];
        }
      };

      pc.onconnectionstatechange = () => {
        if (this.closed) return;
        const st = pc.connectionState;

        if (st === 'failed' || st === 'disconnected' || st === 'closed') {
          this.cb.onError('Voice connection dropped.');
          this.disconnect(true);
        }
      };

      for (const track of stream.getTracks()) {
        pc.addTrack(track, stream);
      }

      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;

      dc.onopen = () => {
        if (this.closed) return;
        this.sendSessionUpdate(opts.snapshot, true);
        this.cb.onStatus('listening');
      };

      dc.onmessage = ev => {
        if (this.closed || typeof ev.data !== 'string') return;

        try {
          const msg = JSON.parse(ev.data) as RealtimeServerEvent;
          this.handleEvent(msg);
        } catch {
          // Ignore malformed events.
        }
      };

      dc.onclose = () => {
        if (!this.closed) this.disconnect();
      };

      const offer = await pc.createOffer();
      if (this.closed) return;
      await pc.setLocalDescription(offer);
      if (this.closed) return;
      if (!offer.sdp) throw new Error('Could not create WebRTC SDP offer.');

      const result = await host.voiceRealtimeConnect({
        sdp: offer.sdp,
        model: opts.model,
        outputModalities: this.spokenReplies ? ['audio'] : ['text'],
        voice: opts.voice,
      });

      if (this.closed) return;

      this.cb.onModel(result.model);
      await pc.setRemoteDescription({type: 'answer', sdp: result.sdp});
    } catch (err) {
      if (this.closed) return;
      const msg =
        err instanceof Error ? err.message : 'Failed to start voice control.';

      this.cb.onError(msg);
      this.disconnect(true);
      throw err;
    }
  }

  disconnect(keepError = false): void {
    if (this.closed) return;
    this.closed = true;

    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }

    this.stopLevelMeter?.();
    this.stopLevelMeter = null;

    this.cb.onLevel(0);

    try {
      this.dc?.close();
    } catch {
      // ignore
    }

    this.dc = null;

    try {
      this.pc?.close();
    } catch {
      // ignore
    }

    this.pc = null;

    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
      this.stream = null;
    }

    if (this.audioEl) {
      this.audioEl.srcObject = null;
      this.audioEl = null;
    }

    if (this.audioCtx) {
      void this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }

    if (!keepError) this.cb.onStatus('idle');
    this.cb.onClosed();
  }

  setMode(mode: VoiceMode, snapshot: VoiceAppSnapshot): void {
    this.mode = mode;
    this.pttHeld = false;
    this.syncTrackEnabled();
    this.sendSessionUpdate(snapshot, true);
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.syncTrackEnabled();
  }

  setSpokenReplies(enabled: boolean, snapshot: VoiceAppSnapshot): void {
    this.spokenReplies = enabled;
    if (this.audioEl) this.audioEl.muted = !enabled;

    if (!enabled) {
      this.send({type: 'output_audio_buffer.clear'});
      this.cb.onStatus(this.responseInFlight ? 'thinking' : 'listening');
    }

    this.sendSessionUpdate(snapshot, true);
  }

  pttStart(): void {
    if (this.mode !== 'ptt' || this.muted || this.closed) return;
    this.pttHeld = true;
    this.syncTrackEnabled();
    this.currentTranscript = '';
    this.currentAssistantText = '';
    this.cb.onTranscript('', false);
    this.cb.onAssistantText('');
    this.cb.onStatus('listening');
  }

  pttEnd(): void {
    if (this.mode !== 'ptt' || !this.pttHeld || this.closed) return;
    this.pttHeld = false;
    this.syncTrackEnabled();
    this.cb.onStatus('thinking');
    this.send({type: 'input_audio_buffer.commit'});
    this.send({type: 'response.create'});
  }

  updateSnapshot(snapshot: VoiceAppSnapshot): void {
    if (this.responseInFlight || this.pendingToolOutputs > 0) {
      this.pendingSnapshot = snapshot;

      return;
    }

    this.pendingSnapshot = null;
    this.sendSessionUpdate(snapshot, false);
  }

  /** Wait for the current goodbye response to finish (up to fallbackMs), then disconnect. */
  disconnectAfterResponse(fallbackMs = 2400): void {
    if (this.closed) return;
    this.closeAfterResponse = true;

    if (this.closeTimer !== null) {
      window.clearTimeout(this.closeTimer);
    }

    this.closeTimer = window.setTimeout(() => {
      this.closeTimer = null;
      this.disconnect();
    }, fallbackMs);
  }

  private syncTrackEnabled(): void {
    if (!this.stream) return;
    const enabled =
      !this.muted &&
      (this.mode === 'vad' || (this.mode === 'ptt' && this.pttHeld));

    for (const track of this.stream.getAudioTracks()) {
      track.enabled = enabled;
    }
  }

  private sendSessionUpdate(snapshot: VoiceAppSnapshot, force: boolean): void {
    if (!this.dc || this.dc.readyState !== 'open') return;
    const instructions = buildVoiceInstructions(snapshot, this.spokenReplies);
    if (!force && instructions === this.lastInstructions) return;
    this.lastInstructions = instructions;

    // On incremental snapshot refreshes, send only updated instructions instead of re-sending
    // the full 20KB tool schema and audio config on every UI change.
    const session: Record<string, unknown> = force
      ? {
          type: 'realtime',
          instructions,
          tools: VOICE_TOOLS,
          tool_choice: 'auto',
          truncation: {type: 'retention_ratio', retention_ratio: 0.8},
          output_modalities: this.spokenReplies ? ['audio'] : ['text'],
          audio: {
            input: {
              transcription: {
                model: 'gpt-4o-mini-transcribe',
              },
              turn_detection:
                this.mode === 'vad'
                  ? {
                      type: 'semantic_vad',
                      eagerness: 'high',
                    }
                  : null,
            },
            ...(this.spokenReplies ? {output: {voice: this.voice}} : {}),
          },
        }
      : {
          type: 'realtime',
          instructions,
        };

    this.send({type: 'session.update', session});
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.dc || this.dc.readyState !== 'open') return;

    try {
      this.dc.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing channel.
    }
  }

  private handleEvent(ev: RealtimeServerEvent): void {
    switch (ev.type) {
      case 'input_audio_buffer.speech_started':
        this.cb.onSpeechStart?.(ev.item_id);

        // Instant barge-in: cut off any in-flight spoken/text reply when the user starts speaking.
        if (this.responseInFlight) {
          this.send({type: 'response.cancel'});

          if (this.spokenReplies) {
            this.send({type: 'output_audio_buffer.clear'});
          }
        }

        this.currentTranscript = '';
        this.currentAssistantText = '';
        this.cb.onTranscript('', false);
        this.cb.onAssistantText('');
        this.cb.onStatus('listening');
        break;

      case 'input_audio_buffer.speech_stopped':
        this.cb.onStatus('thinking');
        break;

      case 'input_audio_buffer.committed':
        if (ev.item_id) {
          this.cb.onInputItemCommitted?.(ev.item_id);
        }

        break;

      case 'conversation.item.input_audio_transcription.delta':
        if (ev.delta) {
          this.currentTranscript += ev.delta;
          this.cb.onTranscript(this.currentTranscript, false, ev.item_id);
        }

        break;

      case 'conversation.item.input_audio_transcription.completed':
        if (typeof ev.transcript === 'string') {
          this.currentTranscript = ev.transcript.trim();
          this.cb.onTranscript(this.currentTranscript, true, ev.item_id);
        }

        break;

      case 'response.created':
        this.responseInFlight = true;
        this.currentAssistantText = '';
        break;

      case 'response.output_text.delta':
      case 'response.output_audio_transcript.delta':
        if (ev.delta) {
          this.currentAssistantText += ev.delta;
          this.cb.onAssistantText(this.currentAssistantText);
          if (this.spokenReplies) this.cb.onStatus('speaking');
        }

        break;

      case 'response.function_call_arguments.done':
        if (ev.call_id && ev.name) {
          void this.runToolCall(ev.call_id, ev.name, ev.arguments ?? '{}');
        }

        break;

      case 'response.done':
        this.responseInFlight = false;
        this.flushFollowupIfReady();

        if (
          !this.responseInFlight &&
          this.pendingToolOutputs === 0 &&
          !this.closed
        ) {
          if (this.closeAfterResponse && !this.needsFollowupResponse) {
            const delay = this.spokenReplies ? 900 : 180;

            if (this.closeTimer !== null) {
              window.clearTimeout(this.closeTimer);
            }

            this.closeTimer = window.setTimeout(() => {
              this.closeTimer = null;
              this.disconnect();
            }, delay);
          } else {
            if (this.pendingSnapshot) {
              const next = this.pendingSnapshot;
              this.pendingSnapshot = null;
              this.sendSessionUpdate(next, false);
            }

            this.cb.onTurnEnd?.();
            this.cb.onStatus('listening');
          }
        }

        break;

      case 'error': {
        const msg = ev.error?.message;

        // Ignore benign "buffer too small" on accidental short PTT taps.
        if (msg && /buffer.*small|empty/i.test(msg)) {
          this.cb.onTurnEnd?.();
          this.cb.onStatus('listening');
          break;
        }

        if (msg) this.cb.onError(msg);
        break;
      }

      default:
        break;
    }
  }

  private async runToolCall(
    callId: string,
    name: string,
    rawArguments: string,
  ): Promise<void> {
    this.pendingToolOutputs++;
    this.currentAssistantText = '';
    this.cb.onAssistantText('');
    this.cb.onStatus('thinking');

    let parsedArgs: Record<string, unknown> = {};

    try {
      const parsed = JSON.parse(rawArguments || '{}');

      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        parsedArgs = parsed as Record<string, unknown>;
      }
    } catch {
      parsedArgs = {};
    }

    let result: VoiceToolResult;
    this.cb.onToolStart?.(name, parsedArgs);

    try {
      result = await this.cb.onToolCall(name, parsedArgs);
    } catch (err) {
      result = {
        ok: false,
        summary: err instanceof Error ? err.message : `Failed to run ${name}`,
      };
    } finally {
      this.cb.onToolEnd?.();
    }

    this.pendingToolOutputs = Math.max(0, this.pendingToolOutputs - 1);
    if (this.closed) return;

    this.send({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(result),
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
    )
      return;

    if (this.pendingSnapshot) {
      const next = this.pendingSnapshot;
      this.pendingSnapshot = null;
      this.sendSessionUpdate(next, false);
    }

    this.needsFollowupResponse = false;
    this.responseInFlight = true;
    this.send({type: 'response.create'});
  }

  private startMeter(stream: MediaStream): void {
    try {
      const ctx = new AudioContext();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.7;
      source.connect(analyser);
      this.audioCtx = ctx;
      this.stopLevelMeter = startAnalyserLevelMeter(
        analyser,
        () =>
          !this.muted &&
          (this.mode === 'vad' || (this.mode === 'ptt' && this.pttHeld)),
        level => this.cb.onLevel(level),
        4.5,
      );
    } catch {
      // Audio meter is purely visual; ignore if AudioContext is unavailable.
    }
  }
}
