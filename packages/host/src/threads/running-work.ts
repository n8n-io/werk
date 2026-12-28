import type {RunningWork} from '@n8n-werk/protocol/host-api/ipc';

import type {AppContext} from '../app-context';

/** What stopping the host now would cut short. */
export function runningWork(ctx: AppContext): RunningWork {
  const agents: RunningWork['agents'] = [];
  let queued = 0;

  for (const {id, title} of ctx.store.threads) {
    const live = ctx.threads.running(id);
    // Messages behind a question or a turn left for the user stay queued until the user is back, restart or not.
    if (!live && !ctx.isStartingTurn(id)) continue;
    queued += ctx.queue.list(id).length;
    agents.push({
      threadId: id,
      title,
      waiting: live && ctx.threads.status(id) === 'waiting',
    });
  }

  return {agents, commands: ctx.threads.runningJobs(), queued};
}
