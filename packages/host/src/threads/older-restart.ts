import {readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';

import {RESUME_MESSAGE} from '@n8n-werk/protocol/constants';

import type {AppContext} from '../app-context';

/** Older than this, the app didn't come straight back: agents starting by themselves would surprise. */
const WITHIN_MS = 15 * 60_000;

/**
 * An app from before logs, updating itself to this one, noted the threads it cut off and told the user they go on. They
 * do, once: later updates need no note.
 */
export async function continueAfterOlderApp(ctx: AppContext): Promise<void> {
  const file = join(ctx.env.dataDir, 'resume-after-restart.json');
  let ids: string[];

  try {
    const text = readFileSync(file, 'utf8');
    // Gone first, so a turn that crashes the app isn't started again at every launch.
    rmSync(file);
    const {at, threadIds} = JSON.parse(text) as {
      at: number;
      threadIds: string[];
    };

    const age = Date.now() - at;
    if (!(age >= 0 && age < WITHIN_MS)) return;
    ids = threadIds;
  } catch {
    return;
  }

  for (const id of ids) {
    const meta = ctx.store.thread(id);
    if (!meta || meta.archivedAt || ctx.threads.busy(id)) continue;

    try {
      if ((await ctx.threads.lastEnded(id)) !== 'interrupted') continue;
      await ctx.startTurn(id, {
        text: RESUME_MESSAGE,
        attachments: [],
        intent: {kind: 'resume'},
        telemetrySource: 'system',
      });

      ctx.trackMessageSent?.(id, {
        delivery: 'send',
        intent: {kind: 'resume'},
        explicitSource: 'system',
      });
    } catch (err) {
      console.error(`Couldn't go on with thread ${id} after the update:`, err);
    }
  }
}
