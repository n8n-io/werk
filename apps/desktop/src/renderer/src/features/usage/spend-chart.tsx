import {XIcon} from 'lucide-react';
import {
  type CSSProperties,
  type PointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

import {SubscriptionCostHint} from '@/components/cost-tag';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {subscriptionCostNote, usd, usdCents} from '@/lib/cost';
import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

import {
  axisTicks,
  bucketMetricAverage,
  type ChartBucket,
  compactTokens,
  type DayTotal,
} from './aggregate';

export type ChartMetric = 'spend' | 'taskAvg' | 'botAvg';

const METRIC_OPTIONS: readonly {
  value: ChartMetric;
  label: string;
}[] = [
  {value: 'spend', label: 'Total spend'},
  {value: 'taskAvg', label: 'Avg / task'},
  {value: 'botAvg', label: 'Avg / bot'},
];

/** A round number at or above `n` for the chart's top line, so its label reads cleanly: $0.50, $2, $15. */
function niceCeiling(n: number): number {
  if (n <= 0) return 1;
  const exp = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find(s => s * exp >= n) ?? 10;

  return step * exp;
}

function formatChartMoney(n: number): string {
  if (n > 0 && n < 0.01) return usd(n);

  return usdCents(n);
}

function metricValue(bucket: ChartBucket, metric: ChartMetric): number {
  if (metric === 'taskAvg') return bucket.taskAvg.cost;
  if (metric === 'botAvg') return bucket.botAvg.cost;

  return bucket.cost;
}

function barStyle(cost: number, max: number, index: number): CSSProperties {
  return {
    height: cost > 0 ? `max(3px, ${(cost / max) * 100}%)` : undefined,
    animationDelay: `${Math.min(index * 10, 260)}ms`,
  };
}

const BAR =
  'w-full origin-bottom animate-[bar-grow_520ms_var(--ease-out)_both] rounded-t-[3px] rounded-b-[1px]';

/** Buckets with no spend get a short stub so the rhythm of the chart stays visible. */
const STUB = 'h-[2px] bg-hairline';

function miniBarClass(cost: number, today: boolean): string {
  if (cost <= 0) return STUB;
  if (today) return 'bg-accent-3';

  return 'bg-accent-3/55';
}

function barFillClass(
  cost: number,
  isSelected: boolean,
  current: boolean,
): string {
  if (cost <= 0) {
    return cn(
      STUB,
      isSelected
        ? 'h-[4px] bg-ink/70'
        : 'group-hover/bar:bg-hairline-strong/40',
    );
  }

  if (isSelected) return 'bg-ink';

  if (current) {
    return 'bg-accent-3 group-hover/bar:bg-[color-mix(in_oklab,var(--color-accent-3),var(--color-ink)_18%)]';
  }

  return 'bg-accent-3/60 group-hover/bar:bg-accent-3';
}

function barStateAttr(
  isSelected: boolean,
  cost: number,
  current: boolean,
): 'selected' | 'empty' | 'current' | 'idle' {
  if (isSelected) return 'selected';
  if (cost <= 0) return 'empty';
  if (current) return 'current';

  return 'idle';
}

function barGapClass(dense: boolean, medium: boolean): string {
  if (dense) return 'gap-px';
  if (medium) return 'gap-[2px] sm:gap-[3px]';

  return 'gap-1 sm:gap-1.5';
}

function useCompactChart(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== 'undefined'
      ? window.matchMedia('(max-width: 639px)').matches
      : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia('(max-width: 639px)');
    const sync = () => setCompact(mql.matches);
    sync();
    mql.addEventListener('change', sync);

    return () => mql.removeEventListener('change', sync);
  }, []);

  return compact;
}

/** A small, quiet strip of daily spend, the last day (today) picked out. */
export function MiniSpendChart({
  totals,
  className,
}: {
  totals: DayTotal[];
  className?: string;
}) {
  const max = Math.max(...totals.map(t => t.cost), Number.EPSILON);

  return (
    <div className={cn('flex h-8 items-end gap-[2px]', className)} aria-hidden>
      {totals.map((t, i) => {
        const today = i === totals.length - 1;

        return (
          <div key={t.day} className="flex h-full min-w-0 flex-1 items-end">
            <div
              data-usage-bar={today ? 'current' : 'idle'}
              className={cn(
                BAR,
                miniBarClass(t.cost, today),
                today &&
                  t.cost > 0 &&
                  'shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-ink)_14%,transparent)]',
              )}
              style={barStyle(t.cost, max, i)}
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Spend, Avg Cost / Task, or Avg Cost / Bot by day or hour as columns over a light grid. Clicking or tapping a column
 * selects it to inspect its exact cost, unit count, and token breakdown; tapping again or pressing Clear returns to
 * the full window. Touch horizontal scrubbing slides smoothly across columns on narrow phones.
 */
export function SpendChart({
  buckets,
  granularity = 'day',
  metric = 'spend',
  onMetricChange,
  selected,
  onSelect,
}: {
  buckets: readonly ChartBucket[];
  granularity?: 'day' | 'hour';
  metric?: ChartMetric;
  onMetricChange?: (metric: ChartMetric) => void;
  selected: string | null;
  onSelect: (key: string | null) => void;
}) {
  const compact = useCompactChart();
  const barsRef = useRef<HTMLDivElement>(null);
  const touchStartX = useRef<number | null>(null);
  const scrubbed = useRef(false);

  const maxVal = Math.max(...buckets.map(t => metricValue(t, metric)), 0);
  const top = niceCeiling(maxVal);
  const dense = buckets.length > 45;
  const medium = buckets.length > 14;
  const ticks = axisTicks(buckets, granularity, compact);
  const selectedBucket = selected
    ? (buckets.find(b => b.key === selected) ?? null)
    : null;

  const unitWord =
    metric === 'taskAvg' ? 'task' : metric === 'botAvg' ? 'bot' : null;

  const refAvg =
    metric === 'taskAvg' || metric === 'botAvg'
      ? bucketMetricAverage(buckets, metric)
      : null;

  const pickAtClientX = (clientX: number) => {
    const el = barsRef.current;
    if (!el || buckets.length === 0) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(
      Math.max((clientX - rect.left) / rect.width, 0),
      0.9999,
    );

    const idx = Math.floor(ratio * buckets.length);
    const target = buckets[idx];
    if (target && target.key !== selected) onSelect(target.key);
  };

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch') return;
    touchStartX.current = e.clientX;
    scrubbed.current = false;
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'touch' || touchStartX.current === null) return;

    if (!scrubbed.current && Math.abs(e.clientX - touchStartX.current) > 8) {
      scrubbed.current = true;
    }

    if (scrubbed.current) {
      pickAtClientX(e.clientX);
    }
  };

  const handlePointerEnd = () => {
    touchStartX.current = null;
  };

  const barAriaLabel = (t: ChartBucket): string => {
    if (metric === 'taskAvg' || metric === 'botAvg') {
      const stat = t[metric];
      const noun = metric === 'taskAvg' ? 'task' : 'bot';

      if (stat.count <= 0) {
        return `${t.label}: no active ${noun}s`;
      }

      return `${t.label}: ${formatChartMoney(stat.cost)} per ${noun} (${formatChartMoney(stat.totalCost)} across ${stat.count} ${stat.count === 1 ? noun : `${noun}s`})`;
    }

    return `${t.label}: ${formatChartMoney(t.cost)}${t.tokens > 0 ? `, ${compactTokens(t.tokens)} tokens` : ''}`;
  };

  const selectedUnitStat =
    selectedBucket && (metric === 'taskAvg' || metric === 'botAvg')
      ? selectedBucket[metric]
      : null;

  const selectedPlanNote = selectedBucket
    ? subscriptionCostNote(selectedBucket.cost, selectedBucket.planCost)
    : null;

  return (
    <div data-usage-chart className="flex min-w-0 flex-col gap-2.5">
      {onMetricChange && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            tabIndex={-1}
            onKeyDown={moveTabFocus}
            aria-label="Chart metric"
            data-usage-metric-group
            className="inline-flex max-w-full min-w-0 items-center gap-0.5 rounded-(--radius-control) border border-hairline-soft bg-surface-card p-0.5"
          >
            {METRIC_OPTIONS.map(opt => {
              const active = metric === opt.value;

              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  tabIndex={active ? 0 : -1}
                  aria-selected={active}
                  data-usage-metric-pill={active ? 'active' : undefined}
                  onClick={() => onMetricChange(opt.value)}
                  className={cn(
                    'inline-flex min-h-7 cursor-pointer items-center justify-center rounded-(--radius-xs) px-2 type-caption font-medium whitespace-nowrap transition-colors duration-(--duration-fast) ease-(--ease-out) sm:h-6 sm:min-h-0 sm:px-2.5',
                    active
                      ? 'bg-selected text-ink shadow-[0_1px_2px_rgb(0_0_0/8%)]'
                      : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {refAvg && unitWord && (
            <span className="inline-flex min-w-0 items-center gap-1.5 type-caption text-muted-ink tabular-nums">
              {refAvg.totalUnits > 0 ? (
                <>
                  <span
                    aria-hidden
                    data-usage-avg-swatch
                    className="w-3 shrink-0 border-accent-3/80 border-t border-dashed"
                  />
                  <span className="truncate">
                    {granularity === 'hour' ? 'Hourly' : 'Daily'} avg{' '}
                    {formatChartMoney(refAvg.cost)} / {unitWord}
                  </span>
                </>
              ) : (
                <span className="truncate text-muted-soft">
                  No active {unitWord}s in range
                </span>
              )}
            </span>
          )}
        </div>
      )}

      <div className="relative h-36 sm:h-44">
        {/* Grid: the top value, halfway, and the baseline. */}
        {[1, 0.5].map(f => (
          <div
            key={f}
            className="pointer-events-none absolute inset-x-0 flex h-0 items-center gap-1.5 sm:gap-2"
            style={{bottom: `${f * 100}%`}}
          >
            <span className="h-px flex-1 border-hairline-soft border-t border-dashed" />
            <span className="w-11 shrink-0 translate-y-[-1px] text-right type-caption text-muted-soft tabular-nums sm:w-12">
              {formatChartMoney(top * f)}
            </span>
          </div>
        ))}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 mr-12 h-px bg-hairline sm:mr-[54px]" />

        {/* Period average reference line across active buckets when viewing Avg / task or Avg / bot. */}
        {refAvg && refAvg.activeBuckets >= 2 && refAvg.cost > 0 && top > 0 && (
          <div
            data-usage-avg-line
            aria-hidden
            className="pointer-events-none absolute inset-x-0 z-10 mr-12 border-accent-3/70 border-t border-dashed sm:mr-[54px]"
            style={{bottom: `${Math.min((refAvg.cost / top) * 100, 100)}%`}}
          />
        )}

        <div
          ref={barsRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          className={cn(
            'absolute inset-0 mr-12 flex touch-pan-y items-end sm:mr-[54px]',
            barGapClass(dense, medium),
          )}
        >
          {buckets.map((t, i) => {
            const val = metricValue(t, metric);
            const isSelected = selected === t.key;
            const dimmed = selected !== null && !isSelected;
            const unitStat =
              metric === 'taskAvg' || metric === 'botAvg' ? t[metric] : null;

            return (
              <Tooltip key={t.key}>
                <TooltipTrigger
                  render={<button type="button" />}
                  className="group/bar flex h-full min-w-0 flex-1 cursor-pointer items-end rounded-t-[4px] outline-none focus-visible:bg-hairline-soft/60"
                  aria-label={barAriaLabel(t)}
                  aria-pressed={isSelected}
                  onClick={() => {
                    if (scrubbed.current) {
                      scrubbed.current = false;

                      return;
                    }

                    onSelect(isSelected ? null : t.key);
                  }}
                >
                  <div
                    data-usage-bar={barStateAttr(isSelected, val, t.current)}
                    className={cn(
                      BAR,
                      'transition-[background-color,opacity,box-shadow] duration-(--duration-fast) ease-(--ease-out)',
                      barFillClass(val, isSelected, t.current),
                      dimmed && 'opacity-45',
                    )}
                    style={barStyle(val, top, i)}
                  />
                </TooltipTrigger>
                <TooltipContent className="max-w-[calc(100vw-24px)]">
                  {unitStat && unitWord ? (
                    unitStat.count > 0 ? (
                      <>
                        <span className="font-medium tabular-nums">
                          {formatChartMoney(unitStat.cost)} / {unitWord}
                        </span>
                        <span className="truncate opacity-75">
                          {t.label} · {formatChartMoney(unitStat.totalCost)}{' '}
                          across {unitStat.count}{' '}
                          {unitStat.count === 1 ? unitWord : `${unitWord}s`}
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="font-medium tabular-nums">$0.00</span>
                        <span className="truncate opacity-75">
                          {t.label} · No active {unitWord}s
                        </span>
                      </>
                    )
                  ) : (
                    <>
                      <span className="font-medium tabular-nums">
                        {formatChartMoney(t.cost)}
                      </span>
                      <span className="truncate opacity-75">
                        {t.label}
                        {t.tokens > 0 && ` · ${compactTokens(t.tokens)} tok`}
                        {t.calls > 0 &&
                          ` · ${t.calls} ${t.calls === 1 ? 'call' : 'calls'}`}
                      </span>
                      {t.planCost > 0 && (
                        <span className="opacity-75">
                          · Included in subscription
                        </span>
                      )}
                    </>
                  )}
                </TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>

      <div className="mr-12 flex justify-between gap-2 type-caption text-muted-soft tabular-nums sm:mr-[54px]">
        {ticks.map(t => (
          <span key={t.key} className="shrink-0 whitespace-nowrap">
            {t.axisLabel}
          </span>
        ))}
      </div>

      {selectedBucket ? (
        <div
          data-usage-inspected
          className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 rounded-(--radius-sm) border border-hairline-soft bg-surface-card px-3 py-2 type-caption"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span
              aria-hidden
              className="size-2 shrink-0 rounded-full bg-accent-3"
            />
            <span className="font-medium text-ink">{selectedBucket.label}</span>
            {selectedUnitStat && unitWord ? (
              selectedUnitStat.count > 0 ? (
                <>
                  <span className="font-semibold text-ink tabular-nums">
                    {formatChartMoney(selectedUnitStat.cost)} / {unitWord}
                  </span>
                  <span className="text-muted-ink tabular-nums">
                    {formatChartMoney(selectedUnitStat.totalCost)} across{' '}
                    {selectedUnitStat.count.toLocaleString()}{' '}
                    {selectedUnitStat.count === 1 ? unitWord : `${unitWord}s`}
                    {' · '}
                    {selectedUnitStat.calls.toLocaleString()}{' '}
                    {selectedUnitStat.calls === 1 ? 'call' : 'calls'}
                  </span>
                </>
              ) : (
                <>
                  <span className="font-semibold text-ink tabular-nums">-</span>
                  <span className="text-muted-ink">No active {unitWord}s</span>
                </>
              )
            ) : (
              <>
                <span className="inline-flex items-center gap-1 font-semibold text-ink tabular-nums">
                  <span>{formatChartMoney(selectedBucket.cost)}</span>
                  {selectedPlanNote && (
                    <SubscriptionCostHint size={12} note={selectedPlanNote} />
                  )}
                </span>
                <span className="text-muted-ink tabular-nums">
                  {selectedBucket.tokens > 0
                    ? `${compactTokens(selectedBucket.tokens)} tokens`
                    : '0 tokens'}
                  {selectedBucket.cacheReadTokens > 0 &&
                    ` (${compactTokens(selectedBucket.cacheReadTokens)} cached)`}
                  {' · '}
                  {selectedBucket.calls.toLocaleString()}{' '}
                  {selectedBucket.calls === 1 ? 'call' : 'calls'}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={() => onSelect(null)}
            className="inline-flex min-h-7 shrink-0 cursor-pointer items-center gap-1 rounded-(--radius-xs) border border-hairline-soft bg-canvas px-2 type-caption font-medium text-muted-ink transition-colors hover:border-hairline hover:text-ink"
          >
            <XIcon size={11} />
            All {granularity === 'hour' ? 'hours' : 'days'}
          </button>
        </div>
      ) : (
        <p className="type-caption text-muted-soft sm:hidden">
          Tap or drag across bars to inspect{' '}
          {granularity === 'hour' ? 'an hour' : 'a day'}.
        </p>
      )}
    </div>
  );
}
