import {host, local} from '../../lib/host';
import {getVoiceRecordings} from '../../lib/voice-recordings';
import {isEcho} from './voice-match';
import {createVoiceRecorder, type VoiceRecorder} from './voice-recorder';
import {voiceVocabulary} from './voice-turn-prompt';
import {createVoiceTurns, type VoiceTurns} from './voice-turns';
import type {VoiceAppSnapshot, VoiceMode} from './voice-types';
import {
  base64ToBytes,
  BaseWsRealtimeClient,
  bytesToBase64,
  type VoiceRealtimeConnectOpts,
} from './ws-realtime-clients';

const RATE = 24000;
/** Takes names to listen for, also while a session runs. */
const KEYWORD_MODEL = 'gpt-transcribe';
const BYTES_PER_MS = (RATE * 2) / 1000;
/** Kept while nobody talks, so a reconnect doesn't miss how a sentence starts. */
const KEEP_QUIET_BYTES = 1500 * BYTES_PER_MS;
const KEEP_BYTES = 60_000 * BYTES_PER_MS;
const RETRY_MS = [0, 300, 1000, 2500, 5000] as const;
/** People let go of the key while the last word is still in the microphone's buffer. */
const RELEASE_MS = 220;
const OPEN_TIMEOUT_MS = 10_000;
const ECHO_MS = 1200;
/** The silence the host asks the service to end a piece at. */
const PIECE_SILENCE_MS = 400;
/** Held back when a reply starts, so the gaps between its pieces are not heard. */
const SPEECH_LEAD_MS = 120;

/** Long enough for the service to hear that someone stopped talking. */
const SILENCE = new Uint8Array(2 * PIECE_SILENCE_MS * BYTES_PER_MS);

/** Languages the user's system lists, as hints for speech recognition. */
function spokenLanguages(): string[] {
  const codes = (navigator.languages ?? [])
    .map(l => l.slice(0, 2).toLowerCase())
    .filter(l => /^[a-z]{2}$/.test(l));

  return [...new Set([...codes, 'en'])].slice(0, 4);
}

/** The recognition settings in use, without the unset ones: the service sends those as null but refuses them. */
function recognitionOf(session: unknown): Record<string, unknown> | null {
  const settings = (
    session as {
      audio?: {input?: {transcription?: Record<string, unknown> | null}};
    } | null
  )?.audio?.input?.transcription;

  return settings
    ? Object.fromEntries(
        Object.entries(settings).filter(([, value]) => value !== null),
      )
    : null;
}

/**
 * Voice in two halves: speech recognition that knows the names in this app writes down what was said, and a model reads
 * it together with the app's state and acts. Audio the service hasn't confirmed is kept, so a dropped connection costs
 * no words.
 */
export class TurnVoiceClient extends BaseWsRealtimeClient {
  private turns: VoiceTurns | null = null;
  private snapshot!: VoiceAppSnapshot;
  private live: (() => VoiceAppSnapshot) | null = null;
  private model = '';
  private voice: string | undefined;
  private vocabulary = '';
  /** How this session recognizes speech, as the service reported it. */
  private recognition: Record<string, unknown> | null = null;
  /** Audio not written down yet, oldest first. */
  private unheard: Uint8Array[] = [];
  /** For each finished piece, how much of `unheard` it took. */
  private pieces = new Map<string, number>();
  /** Push-to-talk speech the service was asked to write down, without a sign yet that it got that. */
  private asked = 0;
  private hearing = false;
  private composing = false;
  private retries = 0;
  private retryTimer: number | null = null;
  private releaseTimer: number | null = null;
  private lastSpoken = '';
  private echoUntil = 0;
  private speech = 0;
  /** A reply is on its way from text to sound. */
  private voicing = false;
  private recorder: VoiceRecorder | null = null;

  async connect(opts: VoiceRealtimeConnectOpts): Promise<void> {
    this.closed = false;
    this.mode = opts.mode;
    this.spokenReplies = opts.spokenReplies;
    this.snapshot = opts.snapshot;
    this.live = opts.liveSnapshot ?? null;
    this.model = opts.model ?? 'gpt-6-sol';
    this.voice = opts.voice;
    this.muted = false;
    this.pttHeld = false;
    this.cb.onStatus('connecting');
    this.cb.onModel(this.model);
    this.turns = this.createTurns();

    try {
      this.audio.setPlaybackEnabled(this.spokenReplies);

      await Promise.all([
        this.audio.start({
          targetSampleRate: RATE,
          onLevel: level => this.cb.onLevel(level),
          onChunk: pcm => this.sendAudio(pcm),
        }),
        this.open().catch(() => this.open()),
      ]);

      if (this.closed) {
        this.audio.stop();

        return;
      }

      this.syncCaptureEnabled();
      this.cb.onStatus('listening');
    } catch (err) {
      if (this.closed) return;

      this.cb.onError(
        err instanceof Error ? err.message : 'Could not start voice control.',
      );

      this.disconnect(true);
    }
  }

  override disconnect(keepError = false): void {
    this.turns?.stop();
    this.turns = null;
    if (this.retryTimer !== null) window.clearTimeout(this.retryTimer);
    if (this.releaseTimer !== null) window.clearTimeout(this.releaseTimer);
    this.retryTimer = null;
    this.releaseTimer = null;
    this.unheard = [];
    this.pieces.clear();
    super.disconnect(keepError);
  }

  updateSnapshot(snapshot: VoiceAppSnapshot): void {
    this.snapshot = snapshot;
    const names = voiceVocabulary(snapshot);
    const key = names.join('\n');
    if (key === this.vocabulary || this.hearing) return;
    // The other models take names only when a session starts.
    if (this.recognition?.model !== KEYWORD_MODEL) return;
    this.vocabulary = key;
    // An update replaces the recognition settings, so it repeats the ones that stay.
    this.sendJson({
      type: 'session.update',
      session: {
        type: 'transcription',
        audio: {
          input: {transcription: {...this.recognition, keywords: names}},
        },
      },
    });
  }

  override setMuted(muted: boolean): void {
    super.setMuted(muted);
    // The service hears nothing from here on, so it would wait forever for the pause that ends what was being said.
    if (muted && this.mode === 'vad' && this.hearing) this.append(SILENCE);
  }

  setMode(mode: VoiceMode): void {
    this.mode = mode;
    this.pttHeld = false;
    this.syncCaptureEnabled();
    // Whether silence ends a piece is part of the session, so it starts over.
    this.reopen();
  }

  setSpokenReplies(enabled: boolean): void {
    this.spokenReplies = enabled;
    const speaking = this.voicing || this.audio.remainingPlaybackMs() > 0;
    this.audio.setPlaybackEnabled(enabled);
    if (enabled) return;
    this.quiet();
    if (speaking && !this.closed && !this.composing) this.finishTurn();
  }

  pttStart(): void {
    if (this.mode !== 'ptt' || this.muted || this.closed) return;

    if (this.releaseTimer !== null) {
      // Pressed again before the last words were in, so it is still the same recording and gets one answer.
      window.clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
      this.pttHeld = true;
      // Connecting in between turned the microphone off, as nobody held the key at that moment.
      this.syncCaptureEnabled();
      this.cb.onStatus('listening');

      return;
    }

    if (!this.unanswered()) {
      this.unheard = [];
      this.sendJson({type: 'input_audio_buffer.clear'});
    }

    this.pttHeld = true;
    this.quiet();
    this.syncCaptureEnabled();
    this.speechStarted();
  }

  pttEnd(): void {
    if (this.mode !== 'ptt' || !this.pttHeld || this.closed) return;
    this.pttHeld = false;
    this.cb.onStatus('thinking');

    this.releaseTimer = window.setTimeout(() => {
      this.releaseTimer = null;
      this.syncCaptureEnabled();
      this.recording()?.speechEnded();
      this.turns?.speechEnded(RELEASE_MS);
      this.commit();
    }, RELEASE_MS);
  }

  /** Asks for the words of what was said with the key held. */
  private commit(): void {
    this.asked += 1;
    this.sendJson({type: 'input_audio_buffer.commit'});
  }

  /** Something said was let go of and has no words yet. */
  private unanswered(): boolean {
    return this.asked > 0 || this.pieces.size > 0;
  }

  /** The user says the last request went wrong. Only kept requests can be marked. */
  markWrong(): void {
    this.recording()?.wrong();
  }

  /** Read each time, so turning recordings off stops them at once. */
  private recording(): VoiceRecorder | null {
    const api = local();

    if (!api || !getVoiceRecordings()) {
      this.recorder = null;

      return null;
    }

    this.recorder ??= createVoiceRecorder({
      save: input => api.voiceRecordingSave(input),
      mark: (id, why) => api.voiceRecordings({action: 'wrong', id, why}),
      snapshot: () => this.now(),
      about: () => ({
        model: this.model,
        mode: this.mode,
        spokenReplies: this.spokenReplies,
        vocabulary: this.vocabulary.split('\n'),
        languages: spokenLanguages(),
      }),
    });

    return this.recorder;
  }

  private createTurns(): VoiceTurns {
    return createVoiceTurns({
      onRequest: (said, before) =>
        this.recording()?.taken(said, before) ?? (() => {}),
      think: input =>
        host.voiceThink({
          ...input,
          model: this.model,
          threadId: this.now().activeThreadId,
        }),
      run: async (name, args, active) => {
        this.cb.onToolStart?.(name, args);

        try {
          return await this.cb.onToolCall(name, args, active);
        } finally {
          this.cb.onToolEnd?.();
        }
      },
      snapshot: () => this.now(),
      spokenReplies: () => this.spokenReplies,
      onHeard: text => {
        this.composing = true;
        this.cb.onAssistantText('');
        this.cb.onTranscript(text, true);
      },
      onThinking: () => this.cb.onStatus('thinking'),
      onReply: text => {
        this.cb.onAssistantText(text);
        if (this.spokenReplies && text) void this.speak(text);
      },
      onIgnored: () =>
        this.cb.onAssistantText("That didn't sound meant for me."),
      onListening: done => {
        if (this.closed) return;

        if (!done) {
          this.cb.onStatus('listening');

          return;
        }

        this.composing = false;
        this.cb.onTurnEnd?.();
        if (!this.voicing) this.finishTurn();
      },
    });
  }

  /** Earlier requests are in the conversation already. */
  private now(): VoiceAppSnapshot {
    return {...(this.live?.() ?? this.snapshot), recentVoiceTurns: undefined};
  }

  private quiet(): void {
    this.speech += 1;
    this.voicing = false;
    this.clearDrainTimer();
    this.audio.clearPlayback();
  }

  /** Plays a reply while the rest of it is still being made. */
  private async speak(text: string): Promise<void> {
    const mine = ++this.speech;
    this.voicing = true;

    try {
      let piece = await host.voiceSpeak({
        text: text.slice(0, 600),
        voice: this.voice,
      });

      this.lastSpoken = text;

      for (;;) {
        const {id, audio} = piece;

        if (this.closed || mine !== this.speech) {
          if (id) void host.voiceSpeakMore({id, stop: true}).catch(() => {});

          return;
        }

        if (audio) {
          this.audio.playPcm16(base64ToBytes(audio), RATE, SPEECH_LEAD_MS);
          this.echoUntil =
            Date.now() + this.audio.remainingPlaybackMs() + ECHO_MS;

          this.cb.onStatus('speaking');
        }

        if (!id) return;
        piece = await host.voiceSpeakMore({id});
      }
    } catch {
      // The reply is on screen as well.
    } finally {
      if (mine === this.speech) {
        this.voicing = false;
        if (!this.closed && !this.composing) this.finishTurn();
      }
    }
  }

  private speechStarted(itemId?: string): void {
    this.hearing = true;
    this.recording()?.speechStarted();
    this.turns?.speechStarted();
    // More of the same request belongs to the turn that is open.
    if (!this.composing) this.cb.onSpeechStart?.(itemId);
    if (!this.audio.remainingPlaybackMs()) this.cb.onStatus('listening');
  }

  private sendAudio(pcm: Uint8Array): void {
    if (this.closed) return;
    this.recording()?.audio(pcm);
    this.unheard.push(pcm);
    let size = this.unheard.reduce((n, c) => n + c.length, 0);
    const keep =
      this.hearing || this.pieces.size ? KEEP_BYTES : KEEP_QUIET_BYTES;

    while (size > keep && this.unheard.length > 1) {
      size -= this.unheard.shift()!.length;

      for (const [id, n] of this.pieces) {
        this.pieces.set(id, Math.max(0, n - 1));
      }
    }

    this.append(pcm);
  }

  private append(pcm: Uint8Array): void {
    this.sendJson({
      type: 'input_audio_buffer.append',
      audio: bytesToBase64(pcm),
    });
  }

  private async open(): Promise<void> {
    const names = voiceVocabulary(this.now());
    this.vocabulary = names.join('\n');
    this.recognition = null;

    const session = await host.voiceRealtimeSession({
      provider: 'openai',
      vocabulary: names,
      languages: spokenLanguages(),
      detectTurns: this.mode === 'vad',
    });

    if (this.closed) return;
    const ws = new WebSocket(session.wsUrl, session.protocols);
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      let opened = false;

      const failed = () => {
        window.clearTimeout(timer);
        if (this.ws === ws) this.ws = null;
        ws.close();
        reject(new Error("Could not reach OpenAI's voice service."));
      };

      const timer = window.setTimeout(failed, OPEN_TIMEOUT_MS);

      ws.onopen = () => {
        opened = true;
        window.clearTimeout(timer);
        if (this.closed || this.ws !== ws) return resolve();
        // Said while there was no connection, or cut off by losing it.
        const push = this.mode === 'ptt';
        const unanswered = push && this.unanswered();
        this.pieces.clear();
        this.asked = 0;
        this.turns?.speechLost();
        for (const pcm of this.unheard) this.append(pcm);

        // With push-to-talk only the key says when it ends, and it may have been let go of in the meantime.
        if (push && (unanswered || this.pttHeld)) this.turns?.speechStarted();

        if (unanswered && !this.pttHeld && this.releaseTimer === null) {
          this.turns?.speechEnded(0);
          this.commit();
        }

        if (!push && this.muted && this.hearing) this.append(SILENCE);
        resolve();
      };

      ws.onmessage = ev => {
        if (this.closed || this.ws !== ws || typeof ev.data !== 'string')
          return;

        try {
          this.handleEvent(JSON.parse(ev.data) as Record<string, unknown>);
        } catch {
          // Ignore malformed event.
        }
      };

      ws.onerror = () => {
        if (!opened) failed();
      };

      ws.onclose = () => {
        if (!opened) return failed();
        if (this.closed || this.ws !== ws) return;
        this.ws = null;
        this.retry();
      };
    });
  }

  private reopen(): void {
    const old = this.ws;
    this.ws = null;
    this.hearing = false;
    old?.close();
    this.retries = 0;
    this.retry();
  }

  private retry(): void {
    if (this.closed || this.retryTimer !== null) return;
    const wait = RETRY_MS[this.retries];

    if (wait === undefined) {
      this.cb.onError('The voice connection dropped. Check your internet.');
      this.disconnect(true);

      return;
    }

    this.retries += 1;
    this.retryTimer = window.setTimeout(() => {
      this.retryTimer = null;
      if (this.closed) return;
      void this.open().catch(() => {
        if (!this.ws) this.retry();
      });
    }, wait);
  }

  private handleEvent(event: Record<string, unknown>): void {
    const id = typeof event.item_id === 'string' ? event.item_id : '';

    switch (event.type) {
      case 'session.created':
        this.recognition = recognitionOf(event.session);
        // Something may have been made or renamed while it connected.
        this.updateSnapshot(this.now());
        break;

      case 'input_audio_buffer.speech_started':
        this.speechStarted(id || undefined);
        break;

      case 'input_audio_buffer.speech_stopped':
        this.recording()?.speechEnded();
        this.turns?.speechEnded(PIECE_SILENCE_MS);
        break;

      case 'input_audio_buffer.committed':
        this.hearing = false;
        this.asked = Math.max(0, this.asked - 1);
        this.pieces.set(id, this.unheard.length);
        break;

      case 'conversation.item.input_audio_transcription.completed':
        this.retries = 0;
        this.dropHeard(id);
        this.heard(
          typeof event.transcript === 'string' ? event.transcript : '',
        );

        break;

      case 'conversation.item.input_audio_transcription.failed':
        this.dropHeard(id);
        this.heard('');
        break;

      case 'error':
        // A tap on the key without a word. Other errors leave the session usable, and a lost one reconnects.
        if (this.mode === 'ptt') {
          this.asked = Math.max(0, this.asked - 1);
          this.heard('');
        }

        break;
    }
  }

  private dropHeard(id: string): void {
    const count = this.pieces.get(id);
    if (count === undefined) return;
    this.pieces.delete(id);
    this.unheard.splice(0, count);

    for (const [other, n] of this.pieces) {
      this.pieces.set(other, Math.max(0, n - count));
    }
  }

  private heard(transcript: string): void {
    const text = transcript.trim();

    const echo = Date.now() < this.echoUntil && isEcho(text, this.lastSpoken);

    if (!text || echo) {
      this.turns?.heard('');

      return;
    }

    this.quiet();
    this.turns?.heard(text, this.mode === 'ptt');
  }
}
