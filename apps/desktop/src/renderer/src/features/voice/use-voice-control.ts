import {useCallback, useEffect, useRef, useState} from 'react';

import {local} from '@/lib/host';
import {isShortcut} from '@/lib/shortcuts';

import {OpenAIRealtimeClient} from './realtime-client';
import {executeVoiceTool} from './voice-actions';
import type {
  VoiceActionLog,
  VoiceAppBridge,
  VoiceAppSnapshot,
  VoiceMode,
  VoiceStatus,
} from './voice-types';

const MAX_ACTION_LOGS = 4;

export interface VoiceControlState {
  active: boolean;
  status: VoiceStatus;
  mode: VoiceMode;
  pttHeld: boolean;
  muted: boolean;
  spokenReplies: boolean;
  level: number;
  model: string | null;
  transcript: string;
  assistantText: string;
  actions: VoiceActionLog[];
  error: string | null;
  micDenied: boolean;
  sync: (bridge: VoiceAppBridge, snapshot: VoiceAppSnapshot) => void;
  start: () => Promise<void>;
  stop: () => void;
  toggle: () => void;
  setMode: (mode: VoiceMode) => void;
  toggleMute: () => void;
  toggleSpokenReplies: () => void;
  requestMicPermission: () => Promise<void>;
  pttStart: () => void;
  pttEnd: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;

  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

export function useVoiceControl(enabled = true): VoiceControlState {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [mode, setModeState] = useState<VoiceMode>('vad');
  const [pttHeld, setPttHeld] = useState(false);
  const [muted, setMuted] = useState(false);
  const [spokenReplies, setSpokenReplies] = useState(false);
  const [level, setLevel] = useState(0);
  const [model, setModel] = useState<string | null>(null);
  const [transcript, setTranscript] = useState('');
  const [assistantText, setAssistantText] = useState('');
  const [actions, setActions] = useState<VoiceActionLog[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [micDenied, setMicDenied] = useState(false);

  const clientRef = useRef<OpenAIRealtimeClient | null>(null);
  const bridgeRef = useRef<VoiceAppBridge | null>(null);
  const snapshotRef = useRef<VoiceAppSnapshot | null>(null);
  const snapshotTimerRef = useRef<number | null>(null);
  const modeRef = useRef(mode);
  const spokenRef = useRef(spokenReplies);
  const statusRef = useRef(status);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    modeRef.current = mode;
    spokenRef.current = spokenReplies;
    statusRef.current = status;
    enabledRef.current = enabled;
  }, [mode, spokenReplies, status, enabled]);

  const sync = useCallback(
    (bridge: VoiceAppBridge, snapshot: VoiceAppSnapshot) => {
      bridgeRef.current = bridge;
      snapshotRef.current = snapshot;

      if (
        !clientRef.current ||
        statusRef.current === 'idle' ||
        statusRef.current === 'connecting'
      )
        return;

      if (snapshotTimerRef.current !== null) {
        window.clearTimeout(snapshotTimerRef.current);
      }

      snapshotTimerRef.current = window.setTimeout(() => {
        snapshotTimerRef.current = null;

        if (snapshotRef.current) {
          clientRef.current?.updateSnapshot(snapshotRef.current);
        }
      }, 180);
    },
    [],
  );

  const stop = useCallback(() => {
    if (snapshotTimerRef.current !== null) {
      window.clearTimeout(snapshotTimerRef.current);
      snapshotTimerRef.current = null;
    }

    const c = clientRef.current;
    clientRef.current = null;
    if (c) c.disconnect();
    setStatus('idle');
    setPttHeld(false);
    setMuted(false);
    setLevel(0);
    setError(null);
    setMicDenied(false);
  }, []);

  const start = useCallback(async () => {
    if (
      !enabledRef.current ||
      clientRef.current ||
      !snapshotRef.current ||
      !bridgeRef.current
    )
      return;
    setError(null);
    setMicDenied(false);
    setTranscript('');
    setAssistantText('');
    setActions([]);
    setStatus('connecting');

    const desktop = local();

    if (desktop) {
      try {
        const mic = await desktop.voiceMicStatus();

        if (mic === 'not-determined') {
          const asked = await desktop.voiceRequestMicPermission();

          if (asked !== 'granted') {
            setMicDenied(true);
            setStatus('error');
            setError('Microphone permission is required for Voice Control.');

            return;
          }
        } else if (mic === 'denied' || mic === 'restricted') {
          setMicDenied(true);
          setStatus('error');
          setError('Microphone access is blocked in macOS Privacy settings.');

          return;
        }
      } catch {
        // Fall through to getUserMedia if desktop check fails.
      }
    }

    const client = new OpenAIRealtimeClient({
      onStatus: next => setStatus(next),
      onLevel: next => setLevel(next),
      onTranscript: text => setTranscript(text),
      onAssistantText: text => setAssistantText(text),
      onModel: m => setModel(m),
      onError: msg => {
        if (/permission|notallowederror|microphone/i.test(msg)) {
          setMicDenied(true);
        }

        setError(msg);
        setStatus('error');
      },
      onClosed: () => {
        if (clientRef.current === client) {
          clientRef.current = null;
        }

        setPttHeld(false);
        setLevel(0);
      },
      onToolCall: async (name, args) => {
        const activeBridge = bridgeRef.current;

        if (!activeBridge) {
          return {ok: false, summary: 'Loop is not ready'};
        }

        const result = await executeVoiceTool(name, args, {
          ...activeBridge,
          endVoiceSession: () => {
            setTimeout(() => stop(), 120);
          },
        });

        setActions(prev => [
          {
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tool: name,
            summary: result.summary,
            ok: result.ok,
            at: Date.now(),
          },
          ...prev.slice(0, MAX_ACTION_LOGS - 1),
        ]);

        return result;
      },
    });

    clientRef.current = client;

    try {
      await client.connect({
        snapshot: snapshotRef.current,
        mode: modeRef.current,
        spokenReplies: spokenRef.current,
      });
    } catch {
      if (clientRef.current === client) clientRef.current = null;
    }
  }, [stop]);

  const toggle = useCallback(() => {
    if (!enabledRef.current) return;

    if (statusRef.current === 'idle' || statusRef.current === 'error') {
      void start();
    } else {
      stop();
    }
  }, [start, stop]);

  const setMode = useCallback((next: VoiceMode) => {
    setModeState(next);
    setPttHeld(false);

    if (snapshotRef.current) {
      clientRef.current?.setMode(next, snapshotRef.current);
    }
  }, []);

  const toggleMute = useCallback(() => {
    setMuted(prev => {
      const next = !prev;
      clientRef.current?.setMuted(next);

      return next;
    });
  }, []);

  const toggleSpokenReplies = useCallback(() => {
    setSpokenReplies(prev => {
      const next = !prev;

      if (snapshotRef.current) {
        clientRef.current?.setSpokenReplies(next, snapshotRef.current);
      }

      return next;
    });
  }, []);

  const requestMicPermission = useCallback(async () => {
    const desktop = local();
    if (!desktop) return;
    const statusAfter = await desktop.voiceRequestMicPermission();

    if (statusAfter === 'granted') {
      setMicDenied(false);
      setError(null);
      void start();
    }
  }, [start]);

  const pttStart = useCallback(() => {
    if (modeRef.current !== 'ptt' || !clientRef.current) return;
    setPttHeld(true);
    clientRef.current.pttStart();
  }, []);

  const pttEnd = useCallback(() => {
    if (modeRef.current !== 'ptt' || !clientRef.current) return;
    setPttHeld(false);
    clientRef.current.pttEnd();
  }, []);

  // Stop any active session immediately when the feature flag is turned off.
  useEffect(() => {
    if (!enabled && statusRef.current !== 'idle') {
      stop();
    }
  }, [enabled, stop]);

  // Global shortcut pushed from Electron main (Cmd+Shift+Space).
  useEffect(() => {
    if (!enabled) return;
    const desktop = local();
    if (!desktop) return;

    return desktop.onVoiceToggle(() => {
      toggle();
    });
  }, [enabled, toggle]);

  // In-app shortcuts: Cmd+Shift+V toggles voice; Esc closes when active; Space holds PTT when in PTT mode.
  useEffect(() => {
    if (!enabled) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (isShortcut('voice-toggle', e)) {
        e.preventDefault();
        toggle();

        return;
      }

      if (statusRef.current === 'idle') return;

      if (e.key === 'Escape' && !isEditableTarget(e.target)) {
        e.preventDefault();
        stop();

        return;
      }

      if (
        isShortcut('voice-ptt', e) &&
        modeRef.current === 'ptt' &&
        !e.repeat &&
        !isEditableTarget(e.target)
      ) {
        e.preventDefault();
        pttStart();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (
        isShortcut('voice-ptt', e) &&
        modeRef.current === 'ptt' &&
        statusRef.current !== 'idle'
      ) {
        pttEnd();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);

    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [enabled, toggle, stop, pttStart, pttEnd]);

  // Clean up on unmount.
  useEffect(() => {
    return () => {
      if (snapshotTimerRef.current !== null) {
        window.clearTimeout(snapshotTimerRef.current);
      }

      clientRef.current?.disconnect();
      clientRef.current = null;
    };
  }, []);

  return {
    active: status !== 'idle',
    status,
    mode,
    pttHeld,
    muted,
    spokenReplies,
    level,
    model,
    transcript,
    assistantText,
    actions,
    error,
    micDenied,
    sync,
    start,
    stop,
    toggle,
    setMode,
    toggleMute,
    toggleSpokenReplies,
    requestMicPermission,
    pttStart,
    pttEnd,
  };
}
