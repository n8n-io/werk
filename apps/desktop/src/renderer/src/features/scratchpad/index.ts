import {deferred} from '@/lib/deferred';

export {ScratchpadNav} from './scratchpad-nav';
export {type ScratchpadState, useScratchpad} from './use-scratchpad';

export const ScratchpadPage = deferred(() =>
  import('./scratchpad-page').then(m => m.ScratchpadPage),
);
