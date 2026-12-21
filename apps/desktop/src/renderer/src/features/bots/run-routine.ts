import type {Bot, BotRoutine} from '@n8n-werk/protocol/host-api/bots';
import {describeSchedule} from '@n8n-werk/protocol/host-api/schedule';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {notify} from '@/lib/notify';

/**
 * Why a routine can't run now, or undefined when it can. The host refuses a run while the bot's conversation has a turn
 * going or is waiting on the user, so the buttons say so before it does.
 */
export function routineBusyReason(
  bot: Pick<Bot, 'name'>,
  thread: Pick<ThreadSummary, 'status'> | undefined,
): string | undefined {
  if (thread?.status === 'running')
    return `${bot.name} is working. Run it when it's done.`;
  if (thread?.status === 'waiting')
    return `${bot.name} is waiting on you. Answer it first.`;

  return undefined;
}

/** Sends a routine into the bot's conversation now, whatever its schedule; a refusal shows as a notice. */
export function runRoutineNow(bot: Bot, routine: Pick<BotRoutine, 'id'>): void {
  void host
    .runBotRoutine(bot.id, routine.id)
    .catch((err: unknown) => notify(ipcErrorMessage(err), 'error'));
}

/** A routine's first line, for menus and lists with room for one. */
export function routineLine(routine: Pick<BotRoutine, 'prompt'>): string {
  return routine.prompt.trim().split('\n')[0] ?? '';
}

/** Schedule text for a routine in lists and menus: its schedule while on, "Ran once" after a one-off fires, else "Paused". */
export function routineScheduleLabel(
  routine: Pick<BotRoutine, 'schedule' | 'enabled' | 'lastRunAt'>,
): string {
  if (routine.enabled) return describeSchedule(routine.schedule);
  if (routine.schedule.kind === 'once' && routine.lastRunAt !== null)
    return 'Ran once';

  return 'Paused';
}
