import {deferred} from '@/lib/deferred';

export {UsageCard} from './usage-card';
export {useUsage} from './use-usage';

export const UsagePage = deferred(() =>
  import('./usage-page').then(m => m.UsagePage),
);
