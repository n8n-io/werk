import {
  AlertCircleIcon,
  CheckIcon,
  MicIcon,
  MicOffIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useState} from 'react';

import {Notice, type NoticeAction} from '@/components/ui/notice';
import {cn} from '@/lib/utils';

import type {VoiceControlState} from './use-voice-control';
import type {VoiceAppBridge, VoiceAppSnapshot} from './voice-types';

interface VoiceHudProps {
  voice: VoiceControlState;
  bridge: VoiceAppBridge;
  snapshot: VoiceAppSnapshot;
  onOpenModelsSettings: () => void;
}

const LISTEN_WEIGHTS = [0.45, 0.9, 1, 0.65] as const;
const SPEAK_DELAYS = [0, 120, 240, 100] as const;

const VOICE_KEYFRAMES = `
@keyframes voice-wave {
  0%, 100% { transform: scaleY(0.32); opacity: 0.6; }
  50% { transform: scaleY(1); opacity: 1; }
}
@keyframes voice-breathe {
  0%, 100% { transform: scale(0.92); opacity: 0.45; }
  50% { transform: scale(1.18); opacity: 0.85; }
}
@keyframes voice-dot {
  0%, 80%, 100% { transform: scale(0.65); opacity: 0.35; }
  40% { transform: scale(1.1); opacity: 0.95; }
}
@keyframes voice-text-shimmer {
  0% { background-position: 100% 0; }
  100% { background-position: -100% 0; }
}
@media (prefers-reduced-motion: reduce) {
  [data-voice-anim] {
    animation: none !important;
    transition: none !important;
  }
}
`;

function VoiceGlyph({
  state,
  level,
  muted,
}: {
  state: 'listening' | 'working' | 'speaking' | 'idle';
  level: number;
  muted: boolean;
}) {
  const haloClass =
    state === 'speaking'
      ? 'bg-teal-400/25'
      : state === 'working'
        ? 'bg-cyan-400/25'
        : state === 'listening' && !muted
          ? 'bg-sky-400/25'
          : 'bg-transparent';

  return (
    <span
      className="relative flex size-6 shrink-0 items-center justify-center"
      aria-hidden="true"
    >
      {/* Soft breathing ambient halo behind the glyph */}
      {!muted && state !== 'idle' ? (
        <span
          data-voice-anim=""
          className={cn(
            'absolute inset-0 rounded-full blur-[6px] transition-colors duration-300',
            haloClass,
          )}
          style={{animation: 'voice-breathe 2.4s ease-in-out infinite'}}
        />
      ) : null}

      {muted ? (
        <MicOffIcon className="relative size-3.5 text-muted-ink" />
      ) : state === 'working' ? (
        <span className="relative flex items-center gap-[3px]">
          {[
            'bg-sky-400 dark:bg-sky-300',
            'bg-cyan-400 dark:bg-cyan-300',
            'bg-teal-400 dark:bg-teal-300',
          ].map((color, i) => (
            <span
              key={i}
              data-voice-anim=""
              className={cn('size-[4px] rounded-full', color)}
              style={{
                animation: `voice-dot 1.1s ease-in-out ${i * 150}ms infinite`,
              }}
            />
          ))}
        </span>
      ) : state === 'speaking' ? (
        <span className="relative flex h-3.5 items-center gap-[2px]">
          {SPEAK_DELAYS.map((delay, i) => (
            <span
              key={i}
              data-voice-anim=""
              className="h-full w-[2px] origin-center rounded-full bg-gradient-to-t from-teal-500 to-cyan-300 dark:from-teal-400 dark:to-cyan-200"
              style={{
                animation: `voice-wave 0.85s ease-in-out ${delay}ms infinite`,
              }}
            />
          ))}
        </span>
      ) : (
        <span className="relative flex h-3.5 items-center gap-[2px]">
          {LISTEN_WEIGHTS.map((w, i) => {
            const pct =
              state === 'listening'
                ? Math.max(
                    26,
                    Math.min(100, Math.round((0.24 + level * w) * 100)),
                  )
                : 26;

            return (
              <span
                key={i}
                className={cn(
                  'w-[2px] rounded-full transition-[height,opacity] duration-75',
                  state === 'listening'
                    ? 'bg-gradient-to-t from-sky-500 to-cyan-300 dark:from-sky-400 dark:to-cyan-200'
                    : 'bg-muted-ink/35',
                )}
                style={{height: `${pct}%`}}
              />
            );
          })}
        </span>
      )}
    </span>
  );
}

export function VoiceHud({
  voice,
  bridge,
  snapshot,
  onOpenModelsSettings,
}: VoiceHudProps) {
  const [liveLevel, setLiveLevel] = useState(voice.level);

  useEffect(() => {
    voice.sync(bridge, snapshot);
  }, [voice, bridge, snapshot]);

  const subscribeLevel = voice.subscribeLevel;

  useEffect(() => {
    if (!subscribeLevel) return;

    return subscribeLevel(setLiveLevel);
  }, [subscribeLevel]);

  if (!voice.active) return null;

  const level = voice.subscribeLevel ? liveLevel : voice.level;

  const isError = voice.status === 'error';
  const isConnecting = voice.status === 'connecting';
  const isThinking = voice.status === 'thinking';
  const isSpeaking = voice.status === 'speaking';
  const isListening =
    voice.status === 'listening' &&
    !voice.muted &&
    (voice.mode === 'vad' || voice.pttHeld);

  const missingKey = Boolean(
    voice.error &&
    /(?:api key|openai_api_key|gemini_api_key|xai_api_key)/i.test(voice.error),
  );

  if (isError) {
    const providerLabel = voice.providerName ?? 'Provider';
    const errorTitle = missingKey
      ? `${providerLabel} API key required`
      : voice.micDenied
        ? 'Microphone access required'
        : 'Voice control error';

    const errorDetail = missingKey
      ? voice.providerName
        ? `Add your ${voice.providerName} API key under Settings → Models to use voice control.`
        : 'Add a provider API key under Settings → Models to use voice control.'
      : (voice.error ?? 'Could not connect to voice control.');

    const errorActions: NoticeAction[] = [];

    if (missingKey) {
      errorActions.push({
        label: 'Open Model Settings',
        primary: true,
        onClick: () => {
          voice.stop();
          onOpenModelsSettings();
        },
      });
    } else if (voice.micDenied) {
      errorActions.push({
        label: 'Grant Mic Access',
        primary: true,
        onClick: () => void voice.requestMicPermission(),
      });
    }

    errorActions.push({
      label: 'Retry',
      primary: errorActions.length === 0,
      onClick: () => void voice.start(),
    });

    return (
      <div
        className="pointer-events-none fixed right-5 bottom-5 z-50 flex flex-col items-end"
        role="region"
        aria-label="Voice control"
      >
        <div className="pointer-events-auto animate-in fade-in-0 slide-in-from-bottom-1 duration-150">
          <Notice
            tone={missingKey || voice.micDenied ? 'warning' : 'error'}
            title={errorTitle}
            lines={[errorDetail]}
            actions={errorActions}
            onDismiss={voice.stop}
          />
        </div>
      </div>
    );
  }

  const transcript = voice.transcript.trim();
  const assistantReply = voice.assistantText.trim();
  const latestAction = voice.actions[0];
  const latestFailure =
    latestAction && !latestAction.ok ? latestAction : undefined;

  const isWorking = isConnecting || isThinking || Boolean(voice.activeTool);
  const hasFailure = Boolean(latestFailure);

  const hasBody = Boolean(
    transcript || voice.activeTool || assistantReply || latestFailure,
  );

  const glyphState: 'listening' | 'working' | 'speaking' | 'idle' = isWorking
    ? 'working'
    : isSpeaking
      ? 'speaking'
      : isListening
        ? 'listening'
        : 'idle';

  const statusLabel = (() => {
    if (isConnecting) return 'Connecting';
    if (voice.activeTool) return 'Working';
    if (isThinking) return 'Thinking';
    if (isSpeaking) return 'Speaking';
    if (voice.muted) return 'Muted';
    if (voice.mode === 'ptt') return voice.pttHeld ? 'Listening' : 'Hold Space';

    return 'Listening';
  })();

  const capLabel = (s: string) =>
    s ? s.charAt(0).toUpperCase() + s.slice(1) : s;

  const contextTarget = (() => {
    if (snapshot.activeTab) {
      if (snapshot.activeTab.kind === 'chat') {
        if (snapshot.activeBot) return snapshot.activeBot.name;

        return snapshot.activeThreadTitle ?? 'New thread';
      }

      return snapshot.activeTab.title;
    }

    if (snapshot.activeView.startsWith('settings:')) {
      return `Settings · ${capLabel(snapshot.activeView.slice('settings:'.length))}`;
    }

    if (snapshot.activeView.startsWith('hub:')) {
      return capLabel(snapshot.activeView.slice('hub:'.length));
    }

    if (snapshot.activeView.startsWith('project:')) {
      return (
        snapshot.activeViewDetail ??
        capLabel(snapshot.activeView.slice('project:'.length))
      );
    }

    return snapshot.activeViewDetail
      ? `${capLabel(snapshot.activeView)} · ${snapshot.activeViewDetail}`
      : capLabel(snapshot.activeView);
  })();

  const contextTooltip = snapshot.activeSelection
    ? `Voice target: ${contextTarget} (lines ${snapshot.activeSelection.startLine}-${snapshot.activeSelection.endLine})`
    : `Voice target: ${contextTarget}`;

  const cardRing = hasFailure
    ? 'border-rose-400/25'
    : isSpeaking
      ? 'border-teal-400/25'
      : isWorking
        ? 'border-cyan-400/25'
        : isListening
          ? 'border-sky-400/20'
          : 'border-hairline';

  return (
    <div
      className="pointer-events-none fixed right-5 bottom-5 z-50 flex flex-col items-end"
      role="region"
      aria-label="Voice control"
    >
      <style>{VOICE_KEYFRAMES}</style>
      <div
        className={cn(
          'group/hud pointer-events-auto border bg-surface-card/92 shadow-lg backdrop-blur-2xl backdrop-saturate-150 transition-all duration-300 ease-out',
          'animate-in fade-in-0 slide-in-from-bottom-1 duration-150',
          hasBody
            ? 'w-[340px] rounded-2xl px-3.5 py-2.5'
            : 'rounded-full px-3 py-1.5',
          cardRing,
        )}
      >
        {/* Minimal header: living glyph + calm status + quiet controls */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <VoiceGlyph state={glyphState} level={level} muted={voice.muted} />
            <span
              role="status"
              aria-live="polite"
              className={cn(
                'shrink-0 text-[12.5px] font-medium tracking-[-0.01em] transition-colors duration-200',
                isSpeaking
                  ? 'text-teal-600 dark:text-teal-300'
                  : isWorking
                    ? 'text-sky-600 dark:text-sky-300'
                    : 'text-ink',
              )}
            >
              {statusLabel}
            </span>
            {contextTarget ? (
              <span
                title={contextTooltip}
                className="max-w-[135px] truncate rounded-full bg-surface-strong/65 px-2 py-0.5 text-[10.5px] text-muted-ink"
              >
                {contextTarget}
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {/* Secondary controls fade in softly on hover so the card stays serene */}
            <div className="flex items-center gap-0.5 opacity-0 transition-opacity duration-150 group-hover/hud:opacity-100 focus-within:opacity-100 [@media(hover:none)]:opacity-100">
              <button
                type="button"
                onClick={() =>
                  voice.setMode(voice.mode === 'vad' ? 'ptt' : 'vad')
                }
                aria-label="Push-to-talk mode"
                aria-pressed={voice.mode === 'ptt'}
                title={
                  voice.mode === 'vad'
                    ? 'Live listening (click for Push-to-Talk)'
                    : 'Push-to-Talk with Space (click for Live)'
                }
                className={cn(
                  'flex h-6 items-center rounded-full px-2 text-[11px] font-medium transition-colors',
                  voice.mode === 'ptt' && voice.pttHeld
                    ? 'bg-sky-500/15 text-sky-600 dark:text-sky-300'
                    : 'text-muted-ink hover:bg-surface-strong/70 hover:text-ink',
                )}
              >
                {voice.mode === 'vad' ? 'Live' : 'Space'}
              </button>

              <button
                type="button"
                onClick={voice.toggleSpokenReplies}
                aria-label="Spoken replies"
                aria-pressed={voice.spokenReplies}
                title={
                  voice.spokenReplies
                    ? 'Spoken replies on (click for silent)'
                    : 'Silent mode (click for spoken replies)'
                }
                className="flex size-6 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-surface-strong/70 hover:text-ink"
              >
                {voice.spokenReplies ? (
                  <Volume2Icon className="size-3.5" />
                ) : (
                  <VolumeXIcon className="size-3.5" />
                )}
              </button>
            </div>

            <button
              type="button"
              onClick={voice.toggleMute}
              aria-label="Mute microphone"
              aria-pressed={voice.muted}
              title={voice.muted ? 'Unmute microphone' : 'Mute microphone'}
              className={cn(
                'flex size-6 items-center justify-center rounded-full transition-colors',
                voice.muted
                  ? 'bg-rose-500/15 text-rose-500 dark:text-rose-300'
                  : 'text-muted-ink hover:bg-surface-strong/70 hover:text-ink',
              )}
            >
              {voice.muted ? (
                <MicOffIcon className="size-3.5" />
              ) : (
                <MicIcon className="size-3.5" />
              )}
            </button>

            <button
              type="button"
              onClick={voice.stop}
              aria-label="Close voice control"
              title="Close voice control (Esc)"
              className="flex size-6 items-center justify-center rounded-full text-muted-ink transition-colors hover:bg-surface-strong/70 hover:text-ink"
            >
              <XIcon className="size-3.5" />
            </button>
          </div>
        </div>

        {/* Single clean conversational flow — no boxes or divider walls */}
        {hasBody ? (
          <div className="mt-2 flex flex-col gap-2 pl-8">
            {transcript ? (
              <p className="max-h-24 overflow-y-auto break-words animate-in fade-in-0 slide-in-from-bottom-1 duration-150 text-[12px] leading-snug text-muted-ink">
                “{transcript}”
              </p>
            ) : null}

            {voice.activeTool ? (
              <p
                data-voice-anim=""
                className="break-words bg-gradient-to-r from-sky-600 via-cyan-400 to-sky-600 bg-clip-text text-[12.5px] font-medium text-transparent dark:from-sky-300 dark:via-cyan-100 dark:to-sky-300 animate-in fade-in-0 duration-150"
                style={{
                  backgroundSize: '200% 100%',
                  animation: 'voice-text-shimmer 2.2s linear infinite',
                }}
              >
                {voice.activeTool}
              </p>
            ) : null}

            {assistantReply ? (
              <p
                aria-live="polite"
                className="max-h-40 overflow-y-auto break-words animate-in fade-in-0 slide-in-from-bottom-1 duration-200 text-[13px] leading-relaxed text-ink"
              >
                {assistantReply}
              </p>
            ) : null}

            {/* Only surface a single inline note when something failed, or a whisper-quiet check when done */}
            {latestFailure ? (
              <div
                role="alert"
                className="flex items-start gap-1.5 text-[11.5px] font-medium text-rose-500 dark:text-rose-300 animate-in fade-in-0 duration-150"
              >
                <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span className="min-w-0 break-words">
                  {latestFailure.summary}
                </span>
              </div>
            ) : !voice.activeTool && latestAction?.ok ? (
              <div
                aria-live="polite"
                aria-atomic="true"
                className="flex items-center gap-1.5 text-[11.5px] text-muted-ink/80 animate-in fade-in-0 duration-200"
              >
                <CheckIcon className="size-3 shrink-0 text-teal-500 dark:text-teal-300" />
                <span className="truncate">{latestAction.summary}</span>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
