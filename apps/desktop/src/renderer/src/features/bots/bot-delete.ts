import type {Bot} from '@n8n-werk/protocol/host-api/bots';

import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';

/** Asks before deleting the bot, then deletes it and calls `onGone`. */
export function confirmDeleteBot(bot: Bot, onGone: () => void): void {
  if (!confirm(`Delete ${bot.name}? Its conversation and folder go with it.`))
    return;
  void host
    .deleteBot(bot.id)
    .then(onGone)
    .catch((err: unknown) => notify(ipcErrorMessage(err), 'error'));
}
