import type {Bot, BotsView} from '@n8n-werk/protocol/host-api/bots';
import {useEffect, useMemo, useState} from 'react';

import {host} from '@/lib/host';

/** Every bot, kept current as the host pushes changes. */
export function useBots(): BotsView | null {
  const [view, setView] = useState<BotsView | null>(null);

  useEffect(() => {
    let live = true;
    const refresh = () =>
      void host
        .listBots()
        .then(v => live && setView(v))
        .catch((err: unknown) => console.error(err));

    refresh();
    const off = host.onBotsChanged(refresh);

    return () => {
      live = false;
      off();
    };
  }, []);

  return view;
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

/** The projects that are bots' places, which project lists leave out. Stable while the bots don't change. */
export function useBotProjectIds(view: BotsView | null): ReadonlySet<string> {
  return useMemo(() => new Set(view?.bots.map(b => b.projectId) ?? []), [view]);
}
