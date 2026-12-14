import {deferred} from '@/lib/deferred';

export {type HubView, isBotsPage, isHubView} from './hub-view';

export const HubPages = deferred(() =>
  import('./hub-pages').then(m => m.HubPages),
);
