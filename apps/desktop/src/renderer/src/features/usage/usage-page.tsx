import type {Bot} from '@n8n-loop/protocol/host-api/bots';
import type {
  AppSettings,
  UsageHourlyEntry,
  Workspace,
} from '@n8n-loop/protocol/host-api/types';
import {CpuIcon, LayersIcon} from 'lucide-react';
import {type ReactNode, useMemo, useState} from 'react';

import {Mascot} from '@/components/mascot';
import {Page, PageHeader, PageTitle} from '@/components/page';
import {Pager} from '@/components/pager';
import {
  type SettingsOption,
  SettingsSelect,
} from '@/components/settings-select';
import {usePage} from '@/components/use-page';
import {BotFace} from '@/features/bots/bot-face';
import {ProjectGlyph} from '@/features/projects';
import {isSubscriptionCredential} from '@/features/settings/credential-state';
import {SidebarNav, SidebarSection} from '@/features/sidebar/sidebar-parts';
import {usd, usdCents} from '@/lib/cost';
import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

import {
  breakdown,
  compactTokens,
  dailyBuckets,
  dayLabel,
  filterUsageEntries,
  formatSpendDelta,
  hasActiveFilters,
  hourLabel,
  hourlyBreakdown,
  hourlyBuckets,
  hourlyWindowUnitCosts,
  last24Hours,
  lastDays,
  previousPeriodTotal,
  previousPeriodUnitCosts,
  type PricedEntry,
  type Slice,
  todayHours,
  type UsageFilters,
  windowUnitCosts,
} from './aggregate';
import {KINDS, kindInfo, type UsageKind} from './kinds';
import {type ChartMetric, SpendChart} from './spend-chart';
import {UsageFilterBar} from './usage-filters';
import {describeUnitCostKpi} from './usage-kpi';

/** The threads row for calls no thread made: dreaming, and memory reviewing threads. */
const NO_THREAD = '';

const RANGE_OPTIONS = [
  {
    value: 'today',
    label: 'Today',
    shortLabel: 'Today',
    desktopLabel: 'Today',
    prevLabel: 'yesterday',
  },
  {
    value: '24h',
    label: 'Last 24 hours',
    shortLabel: '24h',
    desktopLabel: 'Last 24h',
    prevLabel: 'prev 24h',
  },
  {
    value: '7',
    label: 'Last 7 days',
    shortLabel: '7d',
    desktopLabel: '7d',
    prevLabel: 'prev 7d',
  },
  {
    value: '30',
    label: 'Last 30 days',
    shortLabel: '30d',
    desktopLabel: '30d',
    prevLabel: 'prev 30d',
  },
  {
    value: '90',
    label: 'Last 90 days',
    shortLabel: '90d',
    desktopLabel: '90d',
    prevLabel: 'prev 90d',
  },
] as const;

type Range = (typeof RANGE_OPTIONS)[number]['value'];

type BreakdownDimension = 'models' | 'projects' | 'bots';

function isHourlyRange(range: Range): range is '24h' | 'today' {
  return range === '24h' || range === 'today';
}

function rangePhrase(range: Range): string {
  if (range === 'today') return 'Today (00:00–23:59)';
  if (range === '24h') return 'Last 24 hours';

  return `Last ${range} days`;
}

function prevLabel(range: Range): string {
  return RANGE_OPTIONS.find(o => o.value === range)?.prevLabel ?? 'prev period';
}

function emptyWindowLabel(selected: string | null, hourly: boolean): string {
  if (!selected) return 'in this range';

  return hourly ? 'in this hour' : 'on this day';
}

function spendPrefix(approximate: boolean, estimated: boolean): string {
  if (approximate) return '≈';
  if (estimated) return '~';

  return '';
}

function subToneClass(subTone: 'up' | 'down' | 'muted'): string {
  if (subTone === 'down') return 'text-success-ink';
  if (subTone === 'up') return 'text-warning-ink';

  return 'text-muted-soft';
}

function selectedWindowSubtitle(
  selected: string | null,
  hourly: boolean,
  range: Range,
): string {
  if (!selected) return rangePhrase(range);

  return hourly ? hourLabel(Number(selected)) : dayLabel(selected);
}

function selectedShareSuffix(range: Range): string {
  if (range === 'today') return 'today';
  if (range === '24h') return '24h';

  return `${range}d`;
}

function formatCostFigure(n: number): string {
  if (n > 0 && n < 0.01) return usd(n);

  return usdCents(n);
}

function scopeSelectValue(filters: UsageFilters): string {
  const {projectId, botId, modelName, kind} = filters;
  if (botId) return `bot:${botId}`;
  if (projectId) return `project:${projectId}`;
  if (modelName) return `model:${modelName}`;
  if (kind) return `kind:${kind}`;

  return 'all';
}

interface UsageProps {
  entries: PricedEntry[] | null;
  hourlyEntries?: readonly UsageHourlyEntry[] | null;
  error: string | null;
  hourlyError?: string | null;
  workspace: Workspace;
  bots: readonly Bot[];
  settings?: AppSettings | null;
  onClose?: () => void;
  onOpenThread: (threadId: string) => void;
}

/**
 * What n8n Loop's model calls cost, explored by scope: everything, each kind of call (the agent's turns, subagents,
 * reviews, titles, memory's), each project and each model on the left on desktop (and in a top scope selector +
 * interactive breakdown cards on mobile); the picked scope's daily or hourly spend, headline KPIs, cost breakdowns,
 * split by kind, and threads on the right.
 */
export function UsagePage({entries, error, onClose, ...props}: UsageProps) {
  if (error || !entries || entries.length === 0) {
    return (
      <Page
        wide
        className="max-md:px-3.5 max-md:pt-3.5 max-md:pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
        onKeyDown={e => e.key === 'Escape' && onClose?.()}
      >
        <PageHeader>
          <PageTitle>Usage</PageTitle>
        </PageHeader>
        {error ? (
          <p className="type-small text-error-ink">{error}</p>
        ) : !entries ? (
          <p className="type-small text-muted-ink">Loading…</p>
        ) : (
          <NoUsage />
        )}
      </Page>
    );
  }

  return <Explorer entries={entries} onClose={onClose} {...props} />;
}

function Explorer({
  entries,
  hourlyEntries,
  hourlyError,
  workspace,
  bots,
  settings,
  onClose,
  onOpenThread,
}: Omit<UsageProps, 'entries' | 'error'> & {entries: PricedEntry[]}) {
  const subscriptionModels = useMemo(() => {
    const names = new Set<string>();
    if (!settings) return names;

    const subCredIds = new Set(
      settings.credentials.filter(isSubscriptionCredential).map(c => c.id),
    );

    if (subCredIds.size === 0) return names;

    for (const m of settings.models) {
      if (m.credentialId && subCredIds.has(m.credentialId)) {
        names.add(m.name);
        names.add(m.modelId);
        names.add(m.id);
      }
    }

    return names;
  }, [settings]);

  const [range, setRange] = useState<Range>('30');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [botId, setBotId] = useState<string | null>(null);
  const [modelName, setModelName] = useState<string | null>(null);
  const [kind, setKind] = useState<UsageKind | null>(null);
  const [chartMetric, setChartMetric] = useState<ChartMetric>('spend');
  const [selected, setSelected] = useState<string | null>(null);
  const [dimension, setDimension] = useState<BreakdownDimension>('models');
  const hourly = isHourlyRange(range);

  const userProjects = useMemo(() => {
    const botProjectIds = new Set(bots.map(b => b.projectId));

    return workspace.projects.filter(p => !botProjectIds.has(p.id));
  }, [workspace.projects, bots]);

  const lookup = useMemo(() => {
    const byId = new Map(bots.map(b => [b.id, b]));
    const projects = new Map(workspace.projects.map(p => [p.id, p]));
    const threads = new Map(workspace.threads.map(t => [t.id, t]));
    // Each thread's main model: the one its own turns ran on.
    const models = new Map<string, string>();
    for (const e of entries)
      if (e.feature === 'agent' && e.threadId && e.modelName)
        models.set(e.threadId, e.modelName);
    for (const e of hourlyEntries ?? [])
      if (e.feature === 'agent' && e.threadId && e.modelName)
        models.set(e.threadId, e.modelName);

    return {
      bot: (id: string) => byId.get(id),
      project: (id: string) => projects.get(id),
      // A deleted thread's spend stays in the ledger, under its old id.
      names: {
        bot: (id: string) => byId.get(id)?.name ?? 'Deleted bot',
        project: (id: string) => projects.get(id)?.name ?? 'Deleted workspace',
        thread: (id: string) => {
          if (id === NO_THREAD) return 'Memory upkeep';
          const t = threads.get(id);

          return t ? (t.title ?? 'Untitled thread') : 'Deleted thread';
        },
      },
      model: (threadId: string) => models.get(threadId),
    };
  }, [entries, hourlyEntries, workspace, bots]);

  // `navAll` holds full-range totals so scope navigation never shifts when inspecting one bar;
  // `all`, `here` and `b` reflect the active window (either the full range or the inspected day/hour).
  const {
    navAll,
    all,
    here,
    b,
    rangeTotal,
    prevTotal,
    unitCosts,
    prevUnits,
    buckets,
  } = useMemo(() => {
    const recent = hourlyEntries ?? [];
    const baseFilters: UsageFilters = {projectId, botId, modelName};
    const scopedDaily = filterUsageEntries(entries, baseFilters);
    const pickedDaily = kind
      ? filterUsageEntries(scopedDaily, {kind})
      : scopedDaily;

    const scopedHourly = filterUsageEntries(recent, baseFilters);
    const pickedHourly = kind
      ? filterUsageEntries(scopedHourly, {kind})
      : scopedHourly;

    const prev = previousPeriodTotal(range, pickedDaily, pickedHourly);
    const prevUnitStats = previousPeriodUnitCosts(
      range,
      pickedDaily,
      pickedHourly,
    );

    if (isHourlyRange(range)) {
      const hours = range === '24h' ? last24Hours() : todayHours();
      const fullSpan = new Set(hours);
      const hourSpan = selected ? new Set([Number(selected)]) : fullSpan;
      const fullPicked = hourlyBreakdown(pickedHourly, fullSpan, lookup.names);

      return {
        navAll: hourlyBreakdown(recent, fullSpan, lookup.names),
        all: hourlyBreakdown(recent, hourSpan, lookup.names),
        here: hourlyBreakdown(scopedHourly, hourSpan, lookup.names),
        b: selected
          ? hourlyBreakdown(pickedHourly, hourSpan, lookup.names)
          : fullPicked,
        rangeTotal: fullPicked.total,
        prevTotal: prev,
        unitCosts: hourlyWindowUnitCosts(pickedHourly, hourSpan),
        prevUnits: prevUnitStats,
        buckets: hourlyBuckets(pickedHourly, hours),
      };
    }

    const days = lastDays(Number(range));
    const fullSpan = new Set(days);
    const daySpan = selected ? new Set([selected]) : fullSpan;
    const fullPicked = breakdown(pickedDaily, fullSpan, lookup.names);

    return {
      navAll: breakdown(entries, fullSpan, lookup.names),
      all: breakdown(entries, daySpan, lookup.names),
      here: breakdown(scopedDaily, daySpan, lookup.names),
      b: selected ? breakdown(pickedDaily, daySpan, lookup.names) : fullPicked,
      rangeTotal: fullPicked.total,
      prevTotal: prev,
      unitCosts: windowUnitCosts(pickedDaily, daySpan),
      prevUnits: prevUnitStats,
      buckets: dailyBuckets(pickedDaily, days),
    };
  }, [
    range,
    selected,
    entries,
    hourlyEntries,
    projectId,
    botId,
    modelName,
    kind,
    lookup,
  ]);

  const {visible, pager, reset} = usePage(b.threads, 8);

  const filters: UsageFilters = {projectId, botId, modelName, kind};
  const anyFilters = hasActiveFilters(filters);

  const clearFilters = () => {
    setProjectId(null);
    setBotId(null);
    setModelName(null);
    setKind(null);
    setSelected(null);
    reset();
  };

  const selectProject = (nextId: string | null) => {
    setProjectId(nextId);
    setBotId(null);
    setSelected(null);
    reset();
  };

  const selectBot = (nextId: string | null) => {
    setBotId(nextId);
    setProjectId(null);
    setSelected(null);
    reset();
  };

  const selectModel = (nextModel: string | null) => {
    setModelName(nextModel);
    setSelected(null);
    reset();
  };

  const selectKind = (nextKind: UsageKind | null) => {
    setKind(nextKind);
    setSelected(null);
    reset();
  };

  const k = kind ? kindInfo(kind) : null;
  const scopeParts: string[] = [];
  if (botId) scopeParts.push(lookup.names.bot(botId));
  else if (projectId) scopeParts.push(lookup.names.project(projectId));
  if (modelName) scopeParts.push(modelName);
  if (k && scopeParts.length === 0) scopeParts.push(k.label);
  const scopeTitle =
    scopeParts.length > 0 ? scopeParts.join(' · ') : 'Everything';

  const botFace = (id: string, size: number) => {
    const bot = lookup.bot(id);

    return (
      <BotFace
        face={bot?.face}
        shape={bot?.shape}
        size={size}
        seed={id}
        className="shrink-0"
      />
    );
  };

  const nav = (
    key: string,
    active: boolean,
    onClick: () => void,
    icon: ReactNode,
    label: string,
    cost: number,
    title?: string,
  ) => (
    <SidebarNav
      key={key}
      active={active}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
      title={title}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      <span className="shrink-0 type-caption font-normal text-muted-soft tabular-nums">
        {usdCents(cost)}
      </span>
    </SidebarNav>
  );

  const visibleKinds = (group: 'work' | 'memory') =>
    KINDS.filter(
      // Other only shows once something lands there.
      x => x.group === group && (x.id !== 'other' || navAll.kinds.has(x.id)),
    );

  const kindRows = (group: 'work' | 'memory') =>
    visibleKinds(group).map(x =>
      nav(
        x.id,
        kind === x.id && !projectId && !botId && !modelName,
        () => selectKind(kind === x.id ? null : x.id),
        <x.icon size={14} />,
        x.label,
        navAll.kinds.get(x.id)?.cost ?? 0,
        x.about,
      ),
    );

  // Mobile scope picker groups mirror the desktop left rail so every scope is 1 tap away on < 768px.
  const mobileScopeGroups = useMemo(() => {
    const kindsFor = (group: 'work' | 'memory') =>
      KINDS.filter(
        x => x.group === group && (x.id !== 'other' || navAll.kinds.has(x.id)),
      );

    const groups: {label: string; options: SettingsOption[]}[] = [
      {
        label: 'Usage',
        options: [
          {
            value: 'all',
            label: `Everything · ${usdCents(navAll.total)}`,
            icon: <LayersIcon size={12} />,
          },
        ],
      },
      {
        label: 'Work',
        options: kindsFor('work').map(x => ({
          value: `kind:${x.id}`,
          label: `${x.label} · ${usdCents(navAll.kinds.get(x.id)?.cost ?? 0)}`,
          icon: <x.icon size={12} />,
        })),
      },
      {
        label: 'Memory',
        options: kindsFor('memory').map(x => ({
          value: `kind:${x.id}`,
          label: `${x.label} · ${usdCents(navAll.kinds.get(x.id)?.cost ?? 0)}`,
          icon: <x.icon size={12} />,
        })),
      },
    ];

    if (navAll.bots.length > 0) {
      groups.push({
        label: 'Bots',
        options: navAll.bots.map(p => {
          const bot = lookup.bot(p.id);

          return {
            value: `bot:${p.id}`,
            label: `${p.label} · ${usdCents(p.cost)}`,
            icon: (
              <BotFace
                face={bot?.face}
                shape={bot?.shape}
                size={12}
                seed={p.id}
                className="shrink-0"
              />
            ),
          };
        }),
      });
    }

    if (navAll.projects.length > 0) {
      groups.push({
        label: 'Workspaces',
        options: navAll.projects.map(p => ({
          value: `project:${p.id}`,
          label: `${p.label} · ${usdCents(p.cost)}`,
          icon: <ProjectGlyph icon={lookup.project(p.id)?.icon} size={12} />,
        })),
      });
    }

    if (navAll.models.length > 0) {
      groups.push({
        label: 'Models',
        options: navAll.models.map(p => ({
          value: `model:${p.id}`,
          label: `${p.label} · ${usdCents(p.cost)}`,
          icon: <CpuIcon size={12} />,
        })),
      });
    }

    return groups;
  }, [navAll, lookup]);

  const handleMobileScopeChange = (val: string) => {
    if (val === 'all') {
      clearFilters();

      return;
    }

    const colon = val.indexOf(':');
    if (colon < 0) return;
    const prefix = val.slice(0, colon);
    const id = val.slice(colon + 1);

    if (prefix === 'kind') {
      setProjectId(null);
      setBotId(null);
      setModelName(null);
      selectKind(id as UsageKind);
    } else if (prefix === 'bot') {
      setModelName(null);
      setKind(null);
      selectBot(id);
    } else if (prefix === 'project') {
      setModelName(null);
      setKind(null);
      selectProject(id);
    } else if (prefix === 'model') {
      setProjectId(null);
      setBotId(null);
      setKind(null);
      selectModel(id);
    }
  };

  // Available breakdown tabs for the active filters, defaulting cleanly when a tab has no rows.
  const breakdownTabs = useMemo(() => {
    const tabs: {id: BreakdownDimension; label: string; rows: Slice[]}[] = [];

    if (!modelName && b.models.length > 0) {
      tabs.push({id: 'models', label: 'Models', rows: b.models});
    }

    if (!projectId && !botId && b.projects.length > 0) {
      tabs.push({id: 'projects', label: 'Workspaces', rows: b.projects});
    }

    if (!botId && !projectId && b.bots.length > 0) {
      tabs.push({id: 'bots', label: 'Bots', rows: b.bots});
    }

    return tabs;
  }, [modelName, projectId, botId, b.models, b.projects, b.bots]);

  const activeBreakdownTab =
    breakdownTabs.find(t => t.id === dimension) ?? breakdownTabs[0] ?? null;

  const comparisonLabel = prevLabel(range);

  // Spend KPI subtitle / period delta
  const spendDelta = !selected
    ? formatSpendDelta(b.total, prevTotal, comparisonLabel)
    : null;

  let spendSub = rangePhrase(range);
  let spendSubTone: 'up' | 'down' | 'muted' = 'muted';

  if (selected) {
    if (rangeTotal > 0) {
      spendSub = `${percent(b.total, rangeTotal)} of ${selectedShareSuffix(range)}`;
    } else {
      spendSub = hourly ? 'Selected hour' : 'Selected day';
    }
  } else if (spendDelta) {
    spendSub = anyFilters
      ? `${spendDelta.text} · ${percent(b.total, all.total)} share`
      : spendDelta.text;

    if (spendDelta.trend === 'up') spendSubTone = 'up';
    else if (spendDelta.trend === 'down') spendSubTone = 'down';
  } else if (anyFilters) {
    spendSub = `${percent(b.total, all.total)} of all spend`;
  } else if (!hourly && b.total > 0) {
    spendSub = `${formatCostFigure(b.total / Number(range))} / day avg`;
  }

  // Plan calls are priced at API rates but aren't charged: split them out so real spend reads apart.
  if (b.planTotal > 0) {
    spendSub = `API ${formatCostFigure(b.total - b.planTotal)} · Plan ~${formatCostFigure(b.planTotal)}`;
    spendSubTone = 'muted';
  }

  const taskKpi = describeUnitCostKpi({
    stat: unitCosts.task,
    prevStat: prevUnits.task,
    unit: 'task',
    selected: selected !== null,
    comparisonLabel,
  });

  const botKpi = describeUnitCostKpi({
    stat: unitCosts.bot,
    prevStat: prevUnits.bot,
    unit: 'bot',
    selected: selected !== null,
    comparisonLabel,
  });

  const cacheHitPct =
    b.inputTokens > 0
      ? `${Math.round((b.cacheReadTokens / b.inputTokens) * 100)}%`
      : '-';

  const notes = [
    b.unpricedCalls > 0 &&
      `${plural(b.unpricedCalls, 'call')} ran on models without a price and aren't counted. You can give a custom model one by editing it in Settings → Models.`,
    b.unreportedCalls > 0 &&
      `${b.unreportedCalls} ${b.unreportedCalls === 1 ? 'call was' : 'calls were'} stopped or failed before the provider said what ${b.unreportedCalls === 1 ? 'it' : 'they'} used, so ${b.unreportedCalls === 1 ? "it isn't" : "they aren't"} priced.`,
    b.estimated &&
      'Some tokens have no listed price (cache tokens on some models, hour-long cache writes), so they’re counted at the nearest rate and the total is a lower bound.',
    b.approximate &&
      'Calls from before n8n Loop recorded each one are priced at their thread’s model now, and may be dated by their thread.',
  ].filter(Boolean) as string[];

  const DreamIcon = kindInfo('dreaming').icon;
  const mobileScopeLabel = scopeTitle;

  return (
    <div
      data-usage-page
      onKeyDown={e => e.key === 'Escape' && onClose?.()}
      className="mx-auto flex w-full max-w-[1040px] min-w-0 animate-[rise-in_300ms_var(--ease-out)] flex-col gap-4 px-3.5 pt-3.5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] sm:px-5 sm:pt-5 md:h-full md:flex-row md:gap-8 md:px-6 md:pt-[5vh] md:pb-8"
    >
      {/* Mobile scope bar (< 768px): keeps the full scope switcher in reach when the sidebar is closed; MobileShell provides Back. */}
      <div className="flex min-w-0 items-center justify-end gap-2 md:hidden">
        <SettingsSelect
          aria-label="Usage scope"
          align="end"
          label={mobileScopeLabel}
          value={scopeSelectValue(filters)}
          onValueChange={handleMobileScopeChange}
          groups={mobileScopeGroups}
        />
      </div>

      <aside className="hidden w-[232px] shrink-0 flex-col overflow-y-auto md:flex">
        <SidebarSection className="mt-0">Usage</SidebarSection>
        {nav(
          'all',
          !anyFilters,
          clearFilters,
          <LayersIcon size={14} />,
          'Everything',
          navAll.total,
        )}
        <SidebarSection className="mt-5">Work</SidebarSection>
        <div className="flex flex-col gap-0.5">{kindRows('work')}</div>
        <SidebarSection className="mt-5">Memory</SidebarSection>
        <div className="flex flex-col gap-0.5">{kindRows('memory')}</div>
        {navAll.bots.length > 0 && (
          <>
            <SidebarSection className="mt-5">Bots</SidebarSection>
            <div className="flex flex-col gap-0.5">
              {navAll.bots.map(p =>
                nav(
                  p.id,
                  botId === p.id,
                  () => selectBot(botId === p.id ? null : p.id),
                  botFace(p.id, 14),
                  p.label,
                  p.cost,
                ),
              )}
            </div>
          </>
        )}
        {navAll.projects.length > 0 && (
          <>
            <SidebarSection className="mt-5">Workspaces</SidebarSection>
            <div className="flex flex-col gap-0.5">
              {navAll.projects.map(p =>
                nav(
                  p.id,
                  projectId === p.id,
                  () => selectProject(projectId === p.id ? null : p.id),
                  <ProjectGlyph icon={lookup.project(p.id)?.icon} size={14} />,
                  p.label,
                  p.cost,
                ),
              )}
            </div>
          </>
        )}
        {navAll.models.length > 0 && (
          <>
            <SidebarSection className="mt-5">Models</SidebarSection>
            <div className="flex flex-col gap-0.5">
              {navAll.models.map(p =>
                nav(
                  p.id,
                  modelName === p.id,
                  () => selectModel(modelName === p.id ? null : p.id),
                  <CpuIcon size={14} />,
                  p.label,
                  p.cost,
                ),
              )}
            </div>
          </>
        )}
      </aside>

      <main className="flex min-w-0 flex-1 flex-col gap-5 sm:gap-6 md:overflow-y-auto md:pr-1 md:pb-8">
        <header className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 type-small text-muted-ink">
                {anyFilters && (
                  <>
                    <button
                      type="button"
                      onClick={clearFilters}
                      className="cursor-pointer text-muted-ink transition-colors hover:text-ink"
                    >
                      Everything
                    </button>
                    <span aria-hidden className="text-muted-soft">
                      /
                    </span>
                  </>
                )}
                <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink">
                  {projectId && (
                    <ProjectGlyph
                      icon={lookup.project(projectId)?.icon}
                      size={13}
                    />
                  )}
                  {botId && botFace(botId, 13)}
                  {!projectId && !botId && modelName && (
                    <CpuIcon size={13} className="shrink-0 text-muted-ink" />
                  )}
                  {!projectId && !botId && !modelName && k ? (
                    <>
                      <k.icon size={13} className="shrink-0 text-muted-ink" />
                      <span className="truncate">{k.label}</span>
                    </>
                  ) : (
                    <span className="truncate">{scopeTitle}</span>
                  )}
                </span>
              </div>

              <p className="type-caption text-muted-ink">
                {selectedWindowSubtitle(selected, hourly, range)}
                {k && !projectId && !botId && !modelName ? ` · ${k.about}` : ''}
              </p>
            </div>

            <fieldset
              aria-label="Time range"
              data-usage-range-group
              className="m-0 grid w-full min-w-0 grid-cols-5 gap-1 rounded-(--radius-control) border border-hairline-soft bg-surface-card p-1 sm:inline-flex sm:w-auto sm:shrink-0 sm:gap-0.5 sm:p-0.5"
            >
              {RANGE_OPTIONS.map(opt => {
                const active = range === opt.value;

                return (
                  <button
                    key={opt.value}
                    type="button"
                    aria-label={opt.label}
                    aria-pressed={active}
                    data-usage-range-pill={active ? 'active' : undefined}
                    onClick={() => {
                      const next = opt.value;
                      setRange(next);
                      const validKeys = isHourlyRange(next)
                        ? (next === '24h' ? last24Hours() : todayHours()).map(
                            String,
                          )
                        : lastDays(Number(next));

                      if (selected && !validKeys.includes(selected)) {
                        setSelected(null);
                      }

                      reset();
                    }}
                    className={cn(
                      'inline-flex min-h-8 cursor-pointer items-center justify-center rounded-(--radius-xs) px-1.5 type-caption font-medium whitespace-nowrap tabular-nums transition-colors duration-(--duration-fast) ease-(--ease-out) sm:h-7 sm:min-h-0 sm:px-2.5',
                      active
                        ? 'bg-selected text-ink shadow-[0_1px_2px_rgb(0_0_0/8%)]'
                        : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                    )}
                  >
                    <span className="sm:hidden">{opt.shortLabel}</span>
                    <span className="max-sm:hidden">{opt.desktopLabel}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>

          <UsageFilterBar
            projects={navAll.projects}
            models={navAll.models}
            workspaceProjects={userProjects}
            projectId={projectId}
            botId={botId}
            modelName={modelName}
            kind={kind}
            projectIcon={id => lookup.project(id)?.icon}
            projectName={lookup.names.project}
            botName={lookup.names.bot}
            renderBotFace={botFace}
            onProjectChange={selectProject}
            onClearBot={() => selectBot(null)}
            onModelChange={selectModel}
            onClearKind={() => selectKind(null)}
            onClearAll={clearFilters}
          />
        </header>

        {/* Headline KPI cards: 2x3 on phones, 3x2 from sm: upward (top row plots on SpendChart). */}
        <section
          aria-label="Summary metrics"
          className="grid min-w-0 grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-3"
        >
          <KpiCard
            label="Spend"
            value={`${spendPrefix(b.approximate, b.estimated)}${formatCostFigure(b.total)}`}
            title={
              b.planTotal > 0
                ? `${usd(b.total)}: ${usd(b.total - b.planTotal)} on API keys, ${usd(b.planTotal)} at API rates included in your plan`
                : usd(b.total)
            }
            sub={spendSub}
            subTone={spendSubTone}
            active={chartMetric === 'spend'}
            onClick={() => setChartMetric('spend')}
          />
          <KpiCard
            label="Avg / task"
            value={taskKpi.value}
            title={taskKpi.title}
            sub={taskKpi.sub}
            subTone={taskKpi.subTone}
            active={chartMetric === 'taskAvg'}
            onClick={() => setChartMetric('taskAvg')}
          />
          <KpiCard
            label="Avg / bot"
            value={botKpi.value}
            title={botKpi.title}
            sub={botKpi.sub}
            subTone={botKpi.subTone}
            active={chartMetric === 'botAvg'}
            onClick={() => setChartMetric('botAvg')}
          />
          <KpiCard
            label="Tokens"
            value={b.tokens > 0 ? compactTokens(b.tokens) : '0'}
            sub={
              b.tokens > 0
                ? `${compactTokens(b.inputTokens)} in · ${compactTokens(b.outputTokens)} out`
                : 'No priced tokens'
            }
          />
          <KpiCard
            label="Cache hit"
            value={cacheHitPct}
            sub={
              b.cacheReadTokens > 0
                ? `${compactTokens(b.cacheReadTokens)} cached`
                : 'No cache reads'
            }
          />
          <KpiCard
            label="Model calls"
            value={b.calls.toLocaleString()}
            sub={
              b.calls > 0 && b.total > 0
                ? `${usd(b.total / b.calls)} / call`
                : 'No priced calls'
            }
          />
        </section>

        {hourly && hourlyError && (
          <p role="alert" className="type-caption text-error-ink">
            Hourly usage is unavailable: {hourlyError}
          </p>
        )}

        <SpendChart
          buckets={buckets}
          granularity={hourly ? 'hour' : 'day'}
          metric={chartMetric}
          onMetricChange={setChartMetric}
          selected={selected}
          onSelect={setSelected}
        />

        {/* The scope split by kind; picking one narrows the page to it. Hidden once a kind is the only filter. */}
        {!(!projectId && !botId && !modelName && kind) && here.total > 0 && (
          <KindSplit
            costs={here.kinds}
            total={here.total}
            picked={kind}
            onPick={id => selectKind(kind === id ? null : id)}
          />
        )}

        {/* Responsive model / workspace / bot breakdown rows: 2-line stacked cards on < 640px, full columns on sm:+. */}
        {activeBreakdownTab && (b.total > 0 || b.tokens > 0) && (
          <BreakdownSection
            tabs={breakdownTabs}
            active={activeBreakdownTab}
            total={b.total}
            subscriptionModels={subscriptionModels}
            planModels={b.planModels}
            mixedModels={b.mixedModels}
            onTabChange={setDimension}
            renderIcon={(dim, id) => {
              if (dim === 'models') {
                return (
                  <CpuIcon size={14} className="shrink-0 text-muted-ink" />
                );
              }

              if (dim === 'bots') return botFace(id, 14);

              return <ProjectGlyph icon={lookup.project(id)?.icon} size={14} />;
            }}
            onPickRow={(dim, id) => {
              if (dim === 'models') selectModel(id);
              else if (dim === 'projects') selectProject(id);
              else selectBot(id);
            }}
          />
        )}

        <section className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 pb-0.5">
            <h2 className="type-small font-semibold text-ink">
              Threads{' '}
              <span className="font-normal text-muted-ink tabular-nums">
                {b.threads.length}
              </span>
            </h2>
            <Pager {...pager} />
          </div>
          {b.calls === 0 ? (
            <p className="type-small text-muted-ink">
              No model calls here {emptyWindowLabel(selected, hourly)}.
            </p>
          ) : (
            <div className="flex min-w-0 flex-col divide-y divide-hairline-soft overflow-hidden rounded-(--radius-card) border border-hairline-soft bg-surface-card sm:-mx-2 sm:divide-y-0 sm:rounded-none sm:border-0 sm:bg-transparent">
              {visible.map(t => {
                const p = lookup.project(t.projectId);
                const share = b.total > 0 ? t.cost / b.total : 0;
                const dreaming = t.id === NO_THREAD;
                let detail: string | undefined;

                if (dreaming) detail = 'every workspace';
                else if (modelName && !projectId && !botId) {
                  detail = t.botId ? lookup.names.bot(t.botId) : p?.name;
                } else if (!modelName) {
                  detail = lookup.model(t.id);
                }

                let rowIcon: ReactNode = null;

                if (!projectId && !botId) {
                  if (dreaming) {
                    rowIcon = <DreamIcon size={14} className="shrink-0" />;
                  } else if (t.botId) {
                    rowIcon = botFace(t.botId, 14);
                  } else {
                    rowIcon = <ProjectGlyph icon={p?.icon} size={14} />;
                  }
                }

                return (
                  <button
                    key={t.id}
                    type="button"
                    disabled={dreaming}
                    title={`${t.label}: ${plural(t.calls, 'model call')}${dreaming ? '' : '. Open the thread.'}`}
                    onClick={() => onOpenThread(t.id)}
                    className="group relative flex w-full min-w-0 cursor-pointer flex-col gap-1 overflow-hidden px-3 py-2.5 text-left transition-colors duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover disabled:cursor-default disabled:hover:bg-transparent sm:h-9 sm:flex-row sm:items-center sm:gap-2.5 sm:rounded-(--radius-sm) sm:px-2 sm:py-0"
                  >
                    {/* Its share of the scope, as a hairline under the row. */}
                    <span
                      data-usage-share-fill
                      className="pointer-events-none absolute bottom-0 left-3 h-[2px] rounded-full bg-accent-3/50 sm:left-2"
                      style={{width: `calc((100% - 20px) * ${share})`}}
                    />

                    {/* Line 1 on mobile / left columns on desktop */}
                    <span className="relative flex w-full min-w-0 items-center justify-between gap-2 sm:w-auto sm:flex-1 sm:justify-start sm:gap-2.5">
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        {rowIcon}
                        <span className="truncate type-small font-medium text-body-strong sm:font-normal">
                          {t.label}
                        </span>
                        {detail && (
                          <span className="max-w-[180px] shrink-0 truncate type-caption text-muted-soft max-sm:hidden">
                            {detail}
                          </span>
                        )}
                      </span>
                      <span
                        className="shrink-0 type-small font-medium text-ink tabular-nums sm:hidden"
                        title={usd(t.cost)}
                      >
                        {formatCostFigure(t.cost)}
                      </span>
                    </span>

                    {/* Line 2 on mobile (< 640px): model/workspace, tokens, calls, share */}
                    <span className="relative flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 type-caption text-muted-ink tabular-nums sm:hidden">
                      {detail && (
                        <>
                          <span className="max-w-[160px] truncate">
                            {detail}
                          </span>
                          <span aria-hidden className="text-muted-soft">
                            ·
                          </span>
                        </>
                      )}
                      {t.tokens > 0 && (
                        <>
                          <span>{compactTokens(t.tokens)} tok</span>
                          <span aria-hidden className="text-muted-soft">
                            ·
                          </span>
                        </>
                      )}
                      <span>{plural(t.calls, 'call')}</span>
                      <span aria-hidden className="text-muted-soft">
                        ·
                      </span>
                      <span className="text-muted-soft">
                        {percent(t.cost, b.total)}
                      </span>
                    </span>

                    {/* Desktop right columns (sm:+) */}
                    <span className="relative w-16 shrink-0 text-right type-caption text-muted-soft tabular-nums max-sm:hidden">
                      {t.tokens > 0 ? compactTokens(t.tokens) : '-'}
                    </span>
                    <span className="relative w-10 shrink-0 text-right type-caption text-muted-soft tabular-nums max-sm:hidden">
                      {percent(t.cost, b.total)}
                    </span>
                    <span
                      className="relative w-20 shrink-0 text-right type-small text-ink tabular-nums max-sm:hidden"
                      title={usd(t.cost)}
                    >
                      {formatCostFigure(t.cost)}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {notes.length > 0 && (
          <ul className="flex flex-col gap-1 border-hairline-soft border-t pt-3 type-caption text-muted-soft">
            {notes.map(n => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
      </main>
    </div>
  );
}

function KpiCard({
  label,
  value,
  sub,
  subTone = 'muted',
  title,
  active,
  onClick,
}: {
  label: string;
  value: string;
  sub: string;
  subTone?: 'up' | 'down' | 'muted';
  title?: string;
  active?: boolean;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className="flex items-center justify-between gap-1.5">
        <span className="type-caption font-medium text-muted-ink">{label}</span>
        {active && (
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-accent-3"
          />
        )}
      </span>
      <span
        title={title}
        className="text-[19px] leading-6 font-semibold tracking-[-0.02em] whitespace-nowrap text-ink tabular-nums sm:text-[21px] sm:leading-7"
      >
        {value}
      </span>
      <span
        className={cn(
          'truncate type-caption tabular-nums',
          subToneClass(subTone),
        )}
        title={sub}
      >
        {sub}
      </span>
    </>
  );

  const cardClass = cn(
    'flex min-w-0 flex-col justify-between gap-1 rounded-(--radius-card) border bg-surface-card px-3 py-2.5 text-left',
    onClick &&
      'cursor-pointer transition-[border-color,background-color,box-shadow] duration-(--duration-fast) ease-(--ease-out) focus-visible:outline-2 focus-visible:outline-ring',
    active
      ? 'border-accent-3/60 bg-selected/35 shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--color-accent-3)_22%,transparent)]'
      : cn(
          'border-hairline-soft',
          onClick && 'hover:border-hairline hover:bg-floor-hover/50',
        ),
  );

  if (onClick) {
    return (
      <button
        type="button"
        data-usage-kpi
        data-active={active ? 'true' : undefined}
        aria-pressed={active}
        onClick={onClick}
        className={cardClass}
      >
        {content}
      </button>
    );
  }

  return (
    <div data-usage-kpi className={cardClass}>
      {content}
    </div>
  );
}

/**
 * Responsive cost breakdown across models, workspaces, or bots:
 * - `< 640px` (`max-sm`): 2-line stacked rows with full name + cost on line 1, proportional share bar, and
 *   share % / tokens / cache hit / calls on line 2 so model & workspace names never crush or scroll horizontally.
 * - `>= 640px` (`sm:`): crisp multi-column rows.
 */
function BreakdownSection({
  tabs,
  active,
  total,
  subscriptionModels,
  planModels,
  mixedModels,
  onTabChange,
  renderIcon,
  onPickRow,
}: {
  tabs: readonly {id: BreakdownDimension; label: string; rows: Slice[]}[];
  active: {id: BreakdownDimension; label: string; rows: Slice[]};
  total: number;
  subscriptionModels?: ReadonlySet<string>;
  /** Models the ledger recorded as run on a plan, even after the plan was signed out. */
  planModels?: ReadonlySet<string>;
  /** Models with both plan and API-key calls: no Plan badge, as part of their cost is charged. */
  mixedModels?: ReadonlySet<string>;
  onTabChange: (dim: BreakdownDimension) => void;
  renderIcon: (dim: BreakdownDimension, id: string) => ReactNode;
  onPickRow: (dim: BreakdownDimension, id: string) => void;
}) {
  const rows = active.rows.slice(0, 8);

  return (
    <section
      data-usage-breakdown={active.id}
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        {tabs.length > 1 ? (
          <div
            role="tablist"
            tabIndex={-1}
            onKeyDown={moveTabFocus}
            aria-label="Cost breakdown"
            className="inline-flex min-w-0 items-center gap-1 rounded-(--radius-control) border border-hairline-soft bg-surface-card p-0.5"
          >
            {tabs.map(tab => {
              const selected = tab.id === active.id;

              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  tabIndex={selected ? 0 : -1}
                  aria-selected={selected}
                  onClick={() => onTabChange(tab.id)}
                  className={cn(
                    'inline-flex min-h-7 cursor-pointer items-center gap-1.5 rounded-(--radius-xs) px-2.5 type-caption font-medium transition-colors sm:h-6 sm:min-h-0',
                    selected
                      ? 'bg-selected text-ink'
                      : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                  )}
                >
                  <span>{tab.label}</span>
                  <span className="text-muted-soft tabular-nums">
                    {tab.rows.length}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <h2 className="type-small font-semibold text-ink">
            {active.label}{' '}
            <span className="font-normal text-muted-ink tabular-nums">
              {active.rows.length}
            </span>
          </h2>
        )}
      </div>

      <div className="divide-y divide-hairline-soft overflow-hidden rounded-(--radius-card) border border-hairline-soft bg-surface-card">
        {rows.map(row => {
          const share = total > 0 ? Math.min(row.cost / total, 1) : 0;
          const cachePct =
            row.inputTokens > 0 && row.cacheReadTokens > 0
              ? Math.round((row.cacheReadTokens / row.inputTokens) * 100)
              : null;

          const isPlanModel =
            active.id === 'models' &&
            row.tokens > 0 &&
            Boolean(
              planModels?.has(row.id) ||
              (!mixedModels?.has(row.id) &&
                (subscriptionModels?.has(row.id) ||
                  subscriptionModels?.has(row.label))),
            );

          return (
            <button
              key={row.id}
              type="button"
              onClick={() => onPickRow(active.id, row.id)}
              className="flex w-full min-w-0 cursor-pointer flex-col gap-1.5 px-3 py-2.5 text-left transition-colors duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover sm:flex-row sm:items-center sm:gap-3 sm:py-2"
            >
              {/* Name + mobile right-aligned cost */}
              <span className="flex w-full min-w-0 items-center justify-between gap-2 sm:w-auto sm:flex-1">
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  {renderIcon(active.id, row.id)}
                  <span className="min-w-0 truncate type-small font-medium text-ink">
                    {row.label}
                  </span>
                  {isPlanModel && (
                    <span
                      title="Included in your subscription plan; cost shown at API rates"
                      className="shrink-0 rounded-sm bg-surface-soft px-1.5 py-0.5 text-[10px] leading-none font-medium text-muted-ink ring-1 ring-hairline-soft ring-inset"
                    >
                      Plan
                    </span>
                  )}
                </span>
                <span
                  className="shrink-0 type-small font-semibold text-ink tabular-nums sm:hidden"
                  title={
                    isPlanModel
                      ? `${usd(row.cost)} at API rates, included in your plan`
                      : usd(row.cost)
                  }
                >
                  {formatCostFigure(row.cost)}
                </span>
              </span>

              {/* Mobile proportional share bar */}
              <span
                aria-hidden
                className="h-1.5 w-full overflow-hidden rounded-full bg-hairline-soft sm:hidden"
              >
                <span
                  data-usage-share-fill
                  className="block h-full rounded-full bg-accent-3/75"
                  style={{
                    width: `${Math.max(share * 100, row.cost > 0 ? 2 : 0)}%`,
                  }}
                />
              </span>

              {/* Mobile second line: share %, tokens, cache %, calls */}
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 type-caption text-muted-ink tabular-nums sm:hidden">
                <span>{percent(row.cost, total)}</span>
                {row.tokens > 0 && (
                  <>
                    <span aria-hidden className="text-muted-soft">
                      ·
                    </span>
                    <span>{compactTokens(row.tokens)} tokens</span>
                  </>
                )}
                {cachePct !== null && (
                  <>
                    <span aria-hidden className="text-muted-soft">
                      ·
                    </span>
                    <span>{cachePct}% cached</span>
                  </>
                )}
                <span aria-hidden className="text-muted-soft">
                  ·
                </span>
                <span>{plural(row.calls, 'call')}</span>
              </span>

              {/* Desktop columns (sm:+) */}
              <span className="flex shrink-0 items-center gap-2 max-sm:hidden">
                <span
                  aria-hidden
                  className="h-1.5 w-20 overflow-hidden rounded-full bg-hairline-soft"
                >
                  <span
                    data-usage-share-fill
                    className="block h-full rounded-full bg-accent-3/75"
                    style={{
                      width: `${Math.max(share * 100, row.cost > 0 ? 2 : 0)}%`,
                    }}
                  />
                </span>
                <span className="w-9 text-right type-caption text-muted-soft tabular-nums">
                  {percent(row.cost, total)}
                </span>
              </span>
              <span className="w-24 shrink-0 text-right type-caption text-muted-ink tabular-nums max-sm:hidden">
                {row.tokens > 0 ? `${compactTokens(row.tokens)} tok` : '-'}
                {cachePct !== null ? ` · ${cachePct}%` : ''}
              </span>
              <span className="w-14 shrink-0 text-right type-caption text-muted-soft tabular-nums max-sm:hidden">
                {plural(row.calls, 'call')}
              </span>
              <span
                className="w-16 shrink-0 text-right type-small font-medium text-ink tabular-nums max-sm:hidden"
                title={
                  isPlanModel
                    ? `${usd(row.cost)} at API rates, included in your plan`
                    : usd(row.cost)
                }
              >
                {formatCostFigure(row.cost)}
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** One bar split by kind, with a legend whose items narrow the page to that kind. */
function KindSplit({
  costs,
  total,
  picked,
  onPick,
}: {
  costs: ReadonlyMap<UsageKind, {cost: number}>;
  total: number;
  picked: UsageKind | null;
  onPick: (k: UsageKind) => void;
}) {
  const cost = (id: UsageKind) => costs.get(id)?.cost ?? 0;
  const kinds = KINDS.filter(x => cost(x.id) > 0).sort(
    (a, b) => cost(b.id) - cost(a.id),
  );

  return (
    <section className="flex min-w-0 flex-col gap-2.5">
      <div
        className="flex h-1.5 gap-0.5 overflow-hidden rounded-full"
        aria-hidden
      >
        {kinds.map(x => (
          <span
            key={x.id}
            className={cn(
              'h-full min-w-[3px] transition-opacity',
              x.color,
              picked && picked !== x.id && 'opacity-25',
            )}
            style={{flexGrow: cost(x.id) / total}}
          />
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5 sm:-mx-1.5 sm:gap-x-1 sm:gap-y-0.5">
        {kinds.map(x => (
          <button
            key={x.id}
            type="button"
            title={x.about}
            aria-pressed={picked === x.id}
            onClick={() => onPick(x.id)}
            className={cn(
              'flex min-h-8 cursor-pointer items-center gap-1.5 rounded-(--radius-sm) border border-hairline-soft bg-surface-card px-2.5 py-1 type-caption text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink sm:h-6 sm:min-h-0 sm:border-0 sm:bg-transparent sm:px-1.5 sm:py-0',
              picked === x.id &&
                'border-hairline bg-floor-hover text-ink sm:bg-floor-hover',
              picked && picked !== x.id && 'opacity-60',
            )}
          >
            <span className={cn('size-1.5 shrink-0 rounded-full', x.color)} />
            <span className="truncate">{x.label}</span>
            <span className="shrink-0 text-ink tabular-nums">
              {usdCents(cost(x.id))}
            </span>
            <span className="shrink-0 text-muted-soft tabular-nums">
              {percent(cost(x.id), total)}
            </span>
          </button>
        ))}
      </div>
    </section>
  );
}

function plural(n: number, word: string): string {
  return `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
}

/** Whole percent of `total`, or "<1%" for a sliver that would otherwise read as nothing. */
function percent(part: number, total: number): string {
  if (total <= 0) return '0%';
  const p = (part / total) * 100;

  return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`;
}

function NoUsage() {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <Mascot size={56} />
      <p className="type-body-strong text-ink">Nothing spent yet</p>
      <p className="max-w-[340px] type-small text-muted-ink">
        Once the agent answers a message, what it cost shows up here, day by
        day.
      </p>
    </div>
  );
}
