import type {Bot, BotsView} from '@n8n-werk/protocol/host-api/bots';
import type {Workspace} from '@n8n-werk/protocol/host-api/types';
import {useCallback, useEffect, useMemo, useRef, useState} from 'react';

import {host, HOST_RECONNECTED_EVENT} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';

import {collectBotProjectIds} from './bot-project-ids';
import {
  type BotsDisplayState,
  botsDisplayState,
  type BotsLoadStatus,
} from './bots-display-state';

export {type BotsDisplayState, botsDisplayState, type BotsLoadStatus};

const BOTS_RETRY_DELAYS_MS = [500, 1500, 3000, 5000] as const;

export interface BotsState {
  view: BotsView | null;
  status: BotsLoadStatus;
  error: string | null;
  retry: () => void;
}

/** Every bot plus load/error state, kept current as the host pushes changes, with bounded startup retry and reconnect recovery. */
export function useBotsState(): BotsState {
  const [state, setState] = useState<{
    view: BotsView | null;
    status: BotsLoadStatus;
    error: string | null;
  }>({view: null, status: 'loading', error: null});

  const retryRef = useRef<() => void>(() => {});

  useEffect(() => {
    let live = true;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;

    const clearRetry = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const load = () => {
      clearRetry();

      void host
        .listBots()
        .then(v => {
          if (!live) return;
          attempt = 0;
          setState({view: v, status: 'ready', error: null});
        })
        .catch((err: unknown) => {
          console.error(err);
          if (!live) return;
          const delay = BOTS_RETRY_DELAYS_MS[attempt];

          if (delay !== undefined) {
            attempt++;
            retryTimer = setTimeout(() => {
              retryTimer = null;
              if (live) load();
            }, delay);

            return;
          }

          const message = ipcErrorMessage(err).trim() || "Couldn't load bots.";
          setState(prev => ({
            view: prev.view,
            status: prev.view ? 'ready' : 'error',
            error: message,
          }));
        });
    };

    const refresh = () => {
      attempt = 0;
      setState(prev =>
        prev.view ? prev : {view: null, status: 'loading', error: null},
      );

      load();
    };

    retryRef.current = refresh;
    refresh();
    const off = host.onBotsChanged(refresh);
    window.addEventListener(HOST_RECONNECTED_EVENT, refresh);

    return () => {
      live = false;
      clearRetry();
      off();
      window.removeEventListener(HOST_RECONNECTED_EVENT, refresh);
    };
  }, []);

  const retry = useCallback(() => {
    retryRef.current();
  }, []);

  return useMemo(
    () => ({
      view: state.view,
      status: state.status,
      error: state.error,
      retry,
    }),
    [state.view, state.status, state.error, retry],
  );
}

/** Every bot, kept current as the host pushes changes, with bounded startup retry and reconnect recovery. */
export function useBots(): BotsView | null {
  return useBotsState().view;
}

const LAST_BOT_KEY = 'rokura.lastBot';

/** Notes the bot whose conversation was opened, so Bots comes back to it. */
export function rememberBot(id: string): void {
  try {
    localStorage.setItem(LAST_BOT_KEY, id);
  } catch {
    // Without storage Bots opens on the first bot.
  }
}

/** The bot Bots opens on: the one last opened, else the first, never `except` (e.g. one just deleted). Null when there are none. */
export function lastBot(view: BotsView | null, except?: string): Bot | null {
  const bots = (view?.bots ?? []).filter(b => b.id !== except);
  let id: string | null = null;

  try {
    id = localStorage.getItem(LAST_BOT_KEY);
  } catch {
    // Falls back to the first bot.
  }

  return bots.find(b => b.id === id) ?? bots[0] ?? null;
}

export {collectBotProjectIds};

/** The projects that are bots' places, which project lists leave out. Stable while bots and projects don't change. */
export function useBotProjectIds(
  view: BotsView | null,
  projects?: readonly Pick<Workspace, 'id' | 'botId'>[],
): ReadonlySet<string> {
  return useMemo(() => collectBotProjectIds(view, projects), [view, projects]);
}
