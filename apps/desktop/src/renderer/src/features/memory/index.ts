import {deferred} from '@/lib/deferred';

export {MemoryNav} from './memory-nav';
export {type MemoryView, useMemory} from './use-memory';

export const MemoryPage = deferred(() =>
  import('./memory-page').then(m => m.MemoryPage),
);
