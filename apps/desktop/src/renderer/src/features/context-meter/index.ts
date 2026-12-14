import {deferred} from '@/lib/deferred';

export {ContextPanel, ContextToggle} from './context-meter';
export {observationsAt, windowAt} from './context-model';
export {textOf, useThreadContext} from './use-thread-context';

export const ContextPage = deferred(() =>
  import('./context-page').then(m => m.ContextPage),
);
