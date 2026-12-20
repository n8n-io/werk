import type {Bot, BotsView} from '@n8n-werk/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {BotPages} from '@/features/bots/bot-pages';

import type {HubView} from './hub-view';

/** The Bots pages, whichever `hub` says; they talk to the host themselves. */
export function HubPages({
  hub,
  onLeave,
  bots,
  threads,
  onOpenBot,
}: {
  hub: HubView;
  /** Leaves Bots' page for a bot's conversation, never the one `gone` names (just deleted). */
  onLeave: (gone?: string) => void;
  bots: BotsView | null;
  /** The workspace's threads, so a bot's page knows whether its conversation is busy. */
  threads: readonly ThreadSummary[];
  onOpenBot: (bot: Bot) => void;
}) {
  return (
    <BotPages
      page={hub}
      view={bots}
      threads={threads}
      onLeave={onLeave}
      onOpenBot={onOpenBot}
    />
  );
}
