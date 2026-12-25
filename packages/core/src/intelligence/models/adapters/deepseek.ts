import {createDeepSeek} from '@ai-sdk/deepseek';

import type {Adapter} from './adapter.ts';
import {guardedFetch} from './request-guard.ts';

export const deepseek: Adapter = {
  create(id, {apiKey, baseURL, headers}) {
    return createDeepSeek({
      apiKey,
      baseURL,
      headers,
      fetch: guardedFetch,
    })(id);
  },
};
