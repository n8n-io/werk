import type {
  UsageHourlyReport,
  UsageReport,
} from '@n8n-loop/protocol/host-api/types';

import type {AppContext} from '../app-context';
import type {Handlers} from '../dispatcher';

/** The usage page's reports: daily totals across all history, plus recent hourly buckets for Last 24h and Today. */
export function usageHandlers(
  ctx: Pick<AppContext, 'usage'>,
): Pick<Handlers, 'getUsage' | 'getUsageHourly'> {
  return {
    async getUsage(): Promise<UsageReport> {
      return {entries: await ctx.usage.report()};
    },
    async getUsageHourly(): Promise<UsageHourlyReport> {
      return {entries: await ctx.usage.reportHourly()};
    },
  };
}
