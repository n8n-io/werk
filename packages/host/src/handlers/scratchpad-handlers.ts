import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

type ScratchpadHandlers = Pick<
  Handlers,
  | 'listScratchpadPads'
  | 'getScratchpadPad'
  | 'upsertScratchpadPad'
  | 'deleteScratchpadPad'
  | 'readScratchpadEntries'
  | 'upsertScratchpadEntry'
  | 'appendScratchpadEntry'
  | 'deleteScratchpadEntry'
>;

/** Shared scratchpad / ledger handlers for desktop, remote web, and RPC clients. */
export function scratchpadHandlers(
  ctx: Pick<AppContext, 'scratchpad'> & {telemetry?: AppContext['telemetry']},
): ScratchpadHandlers {
  const {scratchpad} = ctx;

  return {
    listScratchpadPads: () => scratchpad.listPads(),
    getScratchpadPad: padId => scratchpad.getPad(padId),
    upsertScratchpadPad: async input => {
      const res = await scratchpad.upsertPad(input);
      ctx.telemetry?.track('scratchpad_used', {
        action: 'create_pad',
        source: 'user',
      });

      return res;
    },
    deleteScratchpadPad: async padId => {
      const res = await scratchpad.deletePad(padId);
      ctx.telemetry?.track('scratchpad_used', {
        action: 'delete_pad',
        source: 'user',
      });

      return res;
    },
    // Re-fetched on every search keystroke and change push; track explicit mutations instead.
    readScratchpadEntries: query => scratchpad.readEntries(query),
    upsertScratchpadEntry: async input => {
      const res = await scratchpad.upsertEntry({
        ...input,
        actor: input.actor ?? 'user',
      });

      ctx.telemetry?.track('scratchpad_used', {
        action: 'upsert',
        source: 'user',
      });

      return res;
    },
    appendScratchpadEntry: async input => {
      const res = await scratchpad.appendEntry({
        ...input,
        actor: input.actor ?? 'user',
      });

      ctx.telemetry?.track('scratchpad_used', {
        action: 'append',
        source: 'user',
      });

      return res;
    },
    deleteScratchpadEntry: async (padId, keyOrId) => {
      const res = await scratchpad.deleteEntry(padId, keyOrId);
      ctx.telemetry?.track('scratchpad_used', {
        action: 'delete',
        source: 'user',
      });

      return res;
    },
  };
}
