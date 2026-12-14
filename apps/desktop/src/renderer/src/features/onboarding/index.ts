import {deferred} from '@/lib/deferred';

export const Onboarding = deferred(() =>
  import('./onboarding').then(m => m.Onboarding),
);
