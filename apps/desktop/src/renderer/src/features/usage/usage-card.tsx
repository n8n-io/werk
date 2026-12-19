import {useMemo} from 'react';

import {DollarIcon} from '@/components/icons';
import {usdCents} from '@/lib/cost';
import {cn} from '@/lib/utils';

import {dailyTotals, lastDays, type PricedEntry} from './aggregate';
import {MiniSpendChart} from './spend-chart';

const DAYS = 5;

/**
 * Today's spend at a glance, as a quiet row at the foot of the sidebar: the last few days as small bars and today's
 * cost. Opens the usage page.
 */
export function UsageCard({
  entries,
  active,
  onOpen,
}: {
  entries: PricedEntry[] | null;
  active: boolean;
  onOpen: () => void;
}) {
  const totals = useMemo(
    () => dailyTotals(entries ?? [], lastDays(DAYS)),
    [entries],
  );

  const today = totals.at(-1)?.cost ?? 0;
  const recent = totals.reduce((n, t) => n + t.cost, 0);
  const plan = totals.reduce((n, t) => n + t.planCost, 0);

  return (
    <button
      type="button"
      onClick={onOpen}
      aria-current={active ? 'page' : undefined}
      title={
        entries
          ? `Usage: ${usdCents(today)} today, ${usdCents(recent)} in ${DAYS} days${plan > 0 ? ` (${usdCents(plan)} of it at API rates, included in your plan)` : ''}`
          : "Usage: what n8n Loop's model calls cost, day by day"
      }
      className={cn(
        'flex h-[30px] w-full cursor-pointer items-center gap-2 rounded-(--radius-sm) px-2 text-left type-small font-medium text-body-strong',
        'transition-[background-color,color] duration-(--duration-fast) ease-(--ease-out)',
        'hover:bg-floor-hover hover:text-ink focus-visible:outline-3 focus-visible:outline-focus-ring focus-visible:outline-solid [&_svg]:text-muted-ink hover:[&_svg]:text-ink',
        active &&
          'selected bg-selected text-ink hover:bg-selected [&_svg]:text-ink',
      )}
    >
      {/* A 16px slot like a row's icon, so "Usage" lines up with the rows' names. */}
      <span className="flex w-4 shrink-0 justify-center">
        <DollarIcon size={14} />
      </span>
      Usage
      <span className="ml-auto flex min-w-0 items-center gap-2">
        {/* Mounted once data arrives, so the bars grow in with it. */}
        {entries && (
          <MiniSpendChart totals={totals} className="h-3 w-[22px] shrink-0" />
        )}
        <span className="shrink-0 type-caption font-normal text-muted-soft tabular-nums">
          {entries ? `${usdCents(today)} today` : '-'}
        </span>
      </span>
    </button>
  );
}
