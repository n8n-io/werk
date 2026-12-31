import type {
  AppActionResult,
  ModAppActionId,
} from '@n8n-werk/protocol/host-api/app-actions';
import type {
  ModNotifyTone,
  ModPromptRequest,
  ModPromptResponseInput,
  ModUiEffect,
} from '@n8n-werk/protocol/host-api/mods';
import {useCallback, useEffect, useRef, useState} from 'react';

import {modLinkPresses} from '@/features/mods/mod-link-presses';
import {modPresses} from '@/features/mods/mod-presses';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {dismissNotice, type NoticeTone, showNotice} from '@/lib/notify';
import {openInSystemBrowser} from '@/lib/web-links';

const TONE_MAP: Record<ModNotifyTone, NoticeTone> = {
  info: 'info',
  done: 'done',
  warn: 'warning',
  error: 'error',
};

export interface ModUiEffectsHandlers {
  /** Runs one of the app's actions for a mod, or says why it didn't. */
  runAppAction: (action: ModAppActionId) => AppActionResult;
  openThread: (threadId: string) => void;
  openFile: (path: string, line?: number) => void;
  openModPanel: (modId: string, panelId: string) => void;
  closePanel?: () => void;
  openModRail: (modId: string, pageId: string) => void;
  openModRailThread?: (input: {
    modId: string;
    pageId: string;
    threadId: string | null;
  }) => void;
  openModArtifact?: (input: {
    modId: string;
    artifactId: string;
    title?: string;
    instanceKey?: string;
    params?: Record<string, unknown>;
    split?: boolean;
  }) => void;
}

/**
 * Listens for one-shot UI effects (notifications, navigation) and interactive prompt requests
 * (confirm, pick, prompt) emitted by active host mods.
 */
export function useModUiEffects(handlers: ModUiEffectsHandlers): {
  activePrompt: ModPromptRequest | null;
  respondPrompt: (response: ModPromptResponseInput) => void;
} {
  const handlersRef = useRef(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  });

  const [promptQueue, setPromptQueue] = useState<ModPromptRequest[]>([]);

  useEffect(() => {
    const offEffect = host.onModUiEffect((effect: ModUiEffect) => {
      if (effect.kind === 'notify') {
        const noticeId = effect.id
          ? `mod:${effect.modId}:${effect.id}`
          : undefined;

        const action = effect.action;
        showNotice({
          ...(noticeId ? {id: noticeId} : {}),
          tone: TONE_MAP[effect.tone] ?? 'info',
          title: effect.title,
          ...(effect.detail ? {lines: [effect.detail]} : {}),
          ...(effect.durationMs ? {duration: effect.durationMs} : {}),
          ...(action
            ? {
                actions: [
                  {
                    label: action.label,
                    primary: true,
                    onClick: () => {
                      if (noticeId) dismissNotice(noticeId);
                      void modPresses
                        .during(press =>
                          host.modsRpc({
                            id: effect.modId,
                            method: action.rpcMethod,
                            payload: action.rpcPayload,
                            press,
                          }),
                        )
                        .catch((err: unknown) => {
                          showNotice({
                            tone: 'error',
                            title: `${effect.modName}: action failed`,
                            lines: [
                              err instanceof Error ? err.message : String(err),
                            ],
                          });
                        });
                    },
                  },
                ],
              }
            : {}),
        });

        return;
      }

      if (effect.kind === 'run-app-action') {
        // Another window made the press: it answers.
        const pressed = modPresses.pressed(effect.press);
        if (!pressed) return;
        const {requestId, action} = effect;

        void pressed
          .then(real =>
            real
              ? handlersRef.current.runAppAction(action)
              : {
                  ok: false as const,
                  reason: 'A mod can only do this while it handles your press.',
                },
          )
          .catch((err: unknown) => ({
            ok: false as const,
            reason: ipcErrorMessage(err),
          }))
          .then(result =>
            host.modsAppActionResult({requestId, ...result}).catch(() => {}),
          );

        return;
      }

      if (effect.kind === 'open-thread') {
        handlersRef.current.openThread(effect.threadId);

        return;
      }

      if (effect.kind === 'open-file') {
        handlersRef.current.openFile(effect.path, effect.line);

        return;
      }

      if (effect.kind === 'open-panel') {
        handlersRef.current.openModPanel(effect.modId, effect.panelId);

        return;
      }

      if (effect.kind === 'close-panel') {
        handlersRef.current.closePanel?.();

        return;
      }

      if (effect.kind === 'open-rail') {
        handlersRef.current.openModRail(effect.modId, effect.pageId);

        return;
      }

      if (effect.kind === 'open-rail-thread') {
        handlersRef.current.openModRailThread?.({
          modId: effect.modId,
          pageId: effect.pageId,
          threadId: effect.threadId,
        });

        return;
      }

      if (effect.kind === 'open-artifact') {
        handlersRef.current.openModArtifact?.({
          modId: effect.modId,
          artifactId: effect.artifactId,
          title: effect.title,
          instanceKey: effect.instanceKey,
          params: effect.params,
          split: effect.split,
        });

        return;
      }

      if (effect.kind === 'open-external') {
        // Electron's setWindowOpenHandler routes http(s) window.open calls to shell.openExternal
        // across macOS, Linux, and Windows; in web/cloud it opens a new browser tab.
        // It can be called with no press behind it (a bot can run a mod's RPC), so unlike a link it never opens a page in
        // Werk's signed-in browser.
        void modLinkPresses.take(effect.modId, effect.url).then(opened => {
          if (!opened) openInSystemBrowser(effect.url);
        });

        return;
      }

      if (effect.kind === 'dismiss-prompt') {
        setPromptQueue(prev =>
          prev.filter(item => item.requestId !== effect.requestId),
        );
      }
    });

    const offPrompt = host.onModPromptRequest((request: ModPromptRequest) => {
      setPromptQueue(prev => [...prev, request]);
    });

    return () => {
      offEffect();
      offPrompt();
    };
  }, []);

  const respondPrompt = useCallback((response: ModPromptResponseInput) => {
    setPromptQueue(prev =>
      prev.filter(item => item.requestId !== response.requestId),
    );

    void host.modsPromptRespond(response).catch(() => {});
  }, []);

  return {
    activePrompt: promptQueue[0] ?? null,
    respondPrompt,
  };
}
