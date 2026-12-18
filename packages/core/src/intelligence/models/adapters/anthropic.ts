import {createAnthropic} from '@ai-sdk/anthropic';

import {createClaudeCodeFetch} from '../subscriptions/claude-cli.ts';
import type {Adapter} from './adapter.ts';
import {guardedFetch} from './request-guard.ts';

export const anthropic: Adapter = {
  create: (id, {apiKey, baseURL, headers, subscription}) =>
    subscription?.kind === 'claude-cli'
      ? createAnthropic({
          apiKey: 'claude-subscription',
          fetch: createClaudeCodeFetch({configDir: subscription.configDir}),
        })(id)
      : createAnthropic({apiKey, baseURL, headers, fetch: guardedFetch})(id),
};
