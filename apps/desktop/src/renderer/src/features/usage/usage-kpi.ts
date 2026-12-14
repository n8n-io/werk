import {usd, usdCents} from '@/lib/cost';

import {formatUnitCostDelta, type UnitCostStat} from './aggregate';

export function formatUsageMoney(n: number): string {
  if (n > 0 && n < 0.01) return usd(n);

  return usdCents(n);
}

export function describeUnitCostKpi({
  stat,
  prevStat,
  unit,
  selected,
  comparisonLabel,
}: {
  stat: UnitCostStat;
  prevStat: UnitCostStat;
  unit: 'task' | 'bot';
  selected: boolean;
  comparisonLabel: string;
}): {
  value: string;
  title?: string;
  sub: string;
  subTone: 'up' | 'down' | 'muted';
} {
  const pluralUnit = stat.count === 1 ? unit : `${unit}s`;

  if (stat.count <= 0) {
    return {
      value: '—',
      sub: `No active ${unit}s`,
      subTone: 'muted',
    };
  }

  const value = formatUsageMoney(stat.cost);
  const title = `${usd(stat.cost)} per ${unit} (${usd(stat.totalCost)} across ${stat.count.toLocaleString()} ${pluralUnit})`;
  const countSummary = `${stat.count.toLocaleString()} ${pluralUnit} · ${formatUsageMoney(stat.totalCost)} total`;

  if (!selected) {
    const delta = formatUnitCostDelta(stat, prevStat, comparisonLabel);

    if (delta) {
      return {
        value,
        title,
        sub: `${delta.text} · ${stat.count.toLocaleString()} ${pluralUnit}`,
        subTone:
          delta.trend === 'down'
            ? 'down'
            : delta.trend === 'up'
              ? 'up'
              : 'muted',
      };
    }
  }

  return {
    value,
    title,
    sub: countSummary,
    subTone: 'muted',
  };
}
