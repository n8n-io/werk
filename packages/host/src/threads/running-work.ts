import type {RunningWork} from '@n8n-werk/protocol/host-api/ipc';

import type {AppContext} from '../app-context';

/** What stopping the host now would cut short. */
export function runningWork(ctx: AppContext): RunningWork {
  const agents: RunningWork['agents'] = [];
  let queued = 0;

  for (const {id, title} of ctx.store.threads) {
    const status = ctx.threads.status(id);
    queued += ctx.queue.list(id).length;
    if (status !== 'idle' || ctx.isStartingTurn(id))
      agents.push({threadId: id, title, waiting: status === 'waiting'});
  }

  return {agents, commands: ctx.threads.runningJobs(), queued};
}
