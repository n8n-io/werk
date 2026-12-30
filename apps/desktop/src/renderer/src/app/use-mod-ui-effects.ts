import type {
  ModNotifyTone,
  ModPromptRequest,
  ModPromptResponseInput,
  ModUiEffect,
} from '@n8n-werk/protocol/host-api/mods';
import {useCallback, useEffect, useRef, useState} from 'react';

import {modLinkPresses} from '@/features/mods/mod-link-presses';
import {host} from '@/lib/host';
import {dismissNotice, type NoticeTone, showNotice} from '@/lib/notify';
import {openInSystemBrowser} from '@/lib/web-links';

const TONE_MAP: Record<ModNotifyTone, NoticeTone> = {
  info: 'info',
  done: 'done',
  warn: 'warning',
  error: 'error',
};

/** Mod notice IDs currently waiting for the window to regain focus, so updates by the same id keep waiting. */
const waitingNoticeIds = new Set<string>();

function clearWaitingNoticeIds(): void {
  waitingNoticeIds.clear();
}

/** Shows a mod's notice, and tells the host so when it kept the notice for a window to show. */
function showModNotice(effect: Extract<ModUiEffect, {kind: 'notify'}>): void {
  const ownId = effect.id ?? effect.heldId;
  const noticeId = ownId ? `mod:${effect.modId}:${ownId}` : undefined;
  const waitForFocus =
    Boolean(effect.heldId) ||
    (noticeId !== undefined && waitingNoticeIds.has(noticeId));

  if (waitForFocus && noticeId && !document.hasFocus()) {
    waitingNoticeIds.add(noticeId);
    window.addEventListener('focus', clearWaitingNoticeIds);
  }

  const action = effect.action;
  showNotice({
    ...(noticeId ? {id: noticeId} : {}),
    tone: TONE_MAP[effect.tone] ?? 'info',
    title: effect.title,
    ...(effect.detail ? {lines: [effect.detail]} : {}),
    ...(effect.durationMs ? {duration: effect.durationMs} : {}),
    ...(waitForFocus ? {waitForFocus: true} : {}),
    ...(noticeId ? {onDismiss: () => waitingNoticeIds.delete(noticeId)} : {}),
    ...(action
      ? {
          actions: [
            {
              label: action.label,
              primary: true,
              onClick: () => {
                if (noticeId) dismissNotice(noticeId);
                void host
                  .modsRpc({
                    id: effect.modId,
                    method: action.rpcMethod,
                    payload: action.rpcPayload,
                  })
                  .catch((err: unknown) => {
                    showNotice({
                      tone: 'error',
                      title: `${effect.modName}: action failed`,
                      lines: [err instanceof Error ? err.message : String(err)],
                    });
                  });
              },
            },
          ],
        }
      : {}),
  });

  if (effect.heldId)
    void host.modsNoticesShown([effect.heldId]).catch(() => {});
}

export interface ModUiEffectsHandlers {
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
        showModNotice(effect);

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

    // Sent while no window was open, e.g. before a click on the system notification opened this one.
    void host
      .modsHeldNotices()
      .then(notices => {
        for (const notice of notices)
          if (notice.kind === 'notify') showModNotice(notice);
      })
      .catch(() => {});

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
