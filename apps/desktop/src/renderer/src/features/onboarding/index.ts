import {createElement} from 'react';

import {AppLoading} from '@/app/app-loading';
import {deferred} from '@/lib/deferred';

export const Onboarding = deferred(
  () => import('./onboarding').then(m => m.Onboarding),
  () => createElement(AppLoading),
);
