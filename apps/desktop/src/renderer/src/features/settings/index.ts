import {deferred} from '@/lib/deferred';

export {NETWORK_OPTIONS, POLICIES} from './policies';
export {SettingsProposalCard} from './settings-proposal-card';
export {
  SETTINGS_TABS,
  type SettingsTabId,
  useSettingsTabs,
} from './settings-tabs';
export {useSettings} from './use-settings';

export const SettingsPage = deferred(() =>
  import('./settings-page').then(m => m.SettingsPage),
);
