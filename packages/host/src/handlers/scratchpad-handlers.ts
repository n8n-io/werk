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
  ctx: Pick<AppContext, 'scratchpad'>,
): ScratchpadHandlers {
  const {scratchpad} = ctx;

  return {
    listScratchpadPads: () => scratchpad.listPads(),
    getScratchpadPad: padId => scratchpad.getPad(padId),
    upsertScratchpadPad: input => scratchpad.upsertPad(input),
    deleteScratchpadPad: padId => scratchpad.deletePad(padId),
    readScratchpadEntries: query => scratchpad.readEntries(query),
    upsertScratchpadEntry: input =>
      scratchpad.upsertEntry({...input, actor: input.actor ?? 'user'}),
    appendScratchpadEntry: input =>
      scratchpad.appendEntry({...input, actor: input.actor ?? 'user'}),
    deleteScratchpadEntry: (padId, keyOrId) =>
      scratchpad.deleteEntry(padId, keyOrId),
  };
}
