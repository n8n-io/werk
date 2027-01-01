import type {Bot, BotsView} from '@n8n-werk/protocol/host-api/bots';
import type {QueuedMessage} from '@n8n-werk/protocol/host-api/types';

import type {BotLook} from '@/features/transcript';

import {BotFace} from './bot-face';
import {botColor} from './bot-palette';
import type {BotWaitingSummary} from './bot-tree';

/** Builds the `BotPeer` list for all bots in `view`, optionally excluding one bot id. */
export function botPeers(
  view: BotsView | null,
  excludeBotId?: string,
): NonNullable<BotLook['peers']> {
  return (view?.bots ?? [])
    .filter(b => b.id !== excludeBotId)
    .map(b => ({
      id: b.id,
      name: b.name,
      threadId: b.threadId,
      avatar: (
        <BotFace
          face={b.face}
          shape={b.shape}
          size={18}
          mood={view?.status?.[b.id] ? 'working' : 'idle'}
          seed={b.id}
        />
      ),
      face: (size: number) => (
        <BotFace face={b.face} shape={b.shape} size={size} seed={b.id} />
      ),
      color: botColor(b.face),
      ...(view?.status?.[b.id] && {status: view.status[b.id]}),
    }));
}

/**
 * How the bot shows in its conversation while it works: its icon, what it's doing when that's known, the messages
 * sent to it that it hasn't put in the conversation yet, and the other bots it may talk to.
 */
export function botLook(
  bot: Bot,
  view: BotsView | null,
  queued: readonly QueuedMessage[] = [],
  waiting?: BotWaitingSummary,
): BotLook {
  const status = view?.status?.[bot.id];
  const sent = queued
    .filter(m => m.steering)
    .map(m => ({
      id: m.id,
      text: m.text.trim() || m.attachments.map(a => a.name).join(', '),
      ...(m.references?.length ? {references: m.references} : {}),
    }));

  const peers = botPeers(view, bot.id);

  return {
    name: bot.name,
    avatar: (
      <BotFace face={bot.face} shape={bot.shape} size={22} seed={bot.id} />
    ),
    color: botColor(bot.face),
    ...(status && {status}),
    ...(sent.length > 0 && {sent}),
    ...(peers.length > 0 && {peers}),
    ...(waiting && {delegatedWaiting: waiting.delegatedWaiting}),
  };
}
