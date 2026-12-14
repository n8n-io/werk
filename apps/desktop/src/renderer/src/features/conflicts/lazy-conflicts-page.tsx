import {deferred} from '@/lib/deferred';

export const ConflictsPage = deferred(() =>
  import('./conflicts-page').then(m => m.ConflictsPage),
);
