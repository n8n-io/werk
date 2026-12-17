import {
  CalendarDaysIcon,
  CalendarIcon,
  CalendarOffIcon,
  ClockIcon,
  HistoryIcon,
  ListIcon,
  PlusIcon,
} from 'lucide-react';

import {SourceIcon} from '@/components/source-icons';
import {SidebarNav, SidebarSection} from '@/features/sidebar/sidebar-parts';

import {matchesDateView} from './date-filters';
import type {TodosState} from './use-todos';

export function TodosNav({todos}: {todos: TodosState}) {
  const {snapshot, view, setView, todayCount, allCount, setSourcesOpen} = todos;
  const tasks = snapshot?.tasks ?? [];
  const sources = snapshot?.sources ?? [];

  const activeTasks = tasks.filter(t => !t.completed && !t.dismissed);
  const visibleSources = sources.filter(
    s => s.id !== 'local' && s.connected && s.config.enabled,
  );

  const countForSource = (id: string) =>
    activeTasks.filter(t => t.source === id).length;

  const tomorrowCount = activeTasks.filter(t =>
    matchesDateView(t, 'tomorrow'),
  ).length;

  const weekCount = activeTasks.filter(t => matchesDateView(t, 'week')).length;
  const lastWeekCount = activeTasks.filter(t =>
    matchesDateView(t, 'last-week'),
  ).length;

  const noDateCount = activeTasks.filter(t =>
    matchesDateView(t, 'nodate'),
  ).length;

  return (
    <div className="flex flex-col gap-3 px-2 py-2">
      <div className="flex flex-col gap-0.5">
        <SidebarSection>Tasks</SidebarSection>

        <SidebarNav
          active={view === 'today'}
          onClick={() => setView('today')}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <ClockIcon size={14} className="shrink-0" />
            Today
          </span>
          {todayCount > 0 && (
            <span className="text-[11px] tabular-nums text-muted-soft">
              {todayCount}
            </span>
          )}
        </SidebarNav>

        <SidebarNav
          active={view === 'tomorrow'}
          onClick={() => setView('tomorrow')}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <CalendarIcon size={14} className="shrink-0" />
            Tomorrow
          </span>
          {tomorrowCount > 0 && (
            <span className="text-[11px] tabular-nums text-muted-soft">
              {tomorrowCount}
            </span>
          )}
        </SidebarNav>

        <SidebarNav
          active={view === 'week'}
          onClick={() => setView('week')}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <CalendarDaysIcon size={14} className="shrink-0" />
            This week
          </span>
          {weekCount > 0 && (
            <span className="text-[11px] tabular-nums text-muted-soft">
              {weekCount}
            </span>
          )}
        </SidebarNav>

        <SidebarNav
          active={view === 'last-week'}
          onClick={() => setView('last-week')}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <HistoryIcon size={14} className="shrink-0" />
            Last week
          </span>
          {lastWeekCount > 0 && (
            <span className="text-[11px] tabular-nums text-muted-soft">
              {lastWeekCount}
            </span>
          )}
        </SidebarNav>

        <SidebarNav
          active={view === 'nodate'}
          onClick={() => setView('nodate')}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <CalendarOffIcon size={14} className="shrink-0" />
            No date
          </span>
          {noDateCount > 0 && (
            <span className="text-[11px] tabular-nums text-muted-soft">
              {noDateCount}
            </span>
          )}
        </SidebarNav>

        <SidebarNav
          active={view === 'all'}
          onClick={() => setView('all')}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <ListIcon size={14} className="shrink-0" />
            All
          </span>
          {allCount > 0 && (
            <span className="text-[11px] tabular-nums text-muted-soft">
              {allCount}
            </span>
          )}
        </SidebarNav>
      </div>

      <div className="flex flex-col gap-0.5">
        <SidebarSection>Sources</SidebarSection>
        {visibleSources.map(src => {
          const count = countForSource(src.id);
          const key = `source:${src.id}` as const;

          return (
            <SidebarNav
              key={src.id}
              active={view === key}
              onClick={() => setView(key)}
              className="justify-between"
            >
              <span className="flex min-w-0 items-center gap-2">
                <SourceIcon source={src.id} size={14} className="shrink-0" />
                <span className="truncate">{src.label}</span>
                {src.connectionState === 'needs-auth' && (
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full bg-attention"
                    title="Needs sign-in"
                  />
                )}
              </span>
              {count > 0 && (
                <span className="text-[11px] tabular-nums text-muted-soft">
                  {count}
                </span>
              )}
            </SidebarNav>
          );
        })}

        <SidebarNav
          onClick={() => setSourcesOpen(true)}
          className="mt-1 text-muted-ink hover:text-ink"
        >
          <span className="flex items-center gap-2">
            <PlusIcon size={14} className="shrink-0" />
            Manage sources
          </span>
        </SidebarNav>
      </div>
    </div>
  );
}
