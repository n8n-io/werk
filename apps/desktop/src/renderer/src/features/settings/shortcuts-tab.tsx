import {SearchIcon, XIcon} from 'lucide-react';

import {SettingsHeader} from '@/components/settings-group';
import {Input} from '@/components/ui/input';
import {cn} from '@/lib/utils';

import {KeyboardMap} from './keyboard-map';
import {ShortcutList} from './shortcut-list';
import {useShortcutsView} from './use-shortcuts-view';

export function ShortcutsTab({blurb}: {blurb: string}) {
  const view = useShortcutsView();
  const hasActiveFilters = Boolean(
    view.selectedKeyId || view.query.trim() || view.filter !== 'all',
  );

  return (
    <section data-testid="shortcuts-settings" className="flex flex-col pb-8">
      <SettingsHeader title="Keyboard shortcuts" description={blurb} />

      <div className="border-t border-hairline-soft pt-5">
        <KeyboardMap
          entries={view.entries}
          rows={view.rows}
          isMac={view.isMac}
          filter={view.filter}
          boundKeyIds={view.boundKeyIds}
          primaryHighlightKeyIds={view.primaryHighlightKeyIds}
          relatedKeyIds={view.relatedKeyIds}
          pressedKeys={view.pressedKeys}
          selectedKeyId={view.selectedKeyId}
          selectedKey={view.selectedKey}
          activeShortcut={view.activeShortcut}
          inspectedKey={view.inspectedKey}
          inspectedKeyShortcuts={view.inspectedKeyShortcuts}
          filteredCount={view.filteredCount}
          totalCount={view.totalCount}
          onToggle={view.toggleKey}
          onHover={view.setHoveredKeyId}
          onClearSelection={view.clearSelection}
        />
      </div>

      <div className="mt-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-hairline-soft">
        <div
          role="tablist"
          aria-label="Shortcut category"
          className="-mb-px flex flex-wrap items-center gap-4"
        >
          {view.filterTabs.map(tab => {
            const selected = view.filter === tab.id;

            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => view.selectFilter(tab.id)}
                className={cn(
                  'relative cursor-pointer border-b-2 px-0.5 pt-1 pb-2.5 type-small whitespace-nowrap transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
                  selected
                    ? 'border-ink font-medium text-ink'
                    : 'border-transparent text-muted-ink hover:text-ink',
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="relative mb-2 w-52 max-md:w-full">
          <SearchIcon
            size={13}
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-ink"
          />
          <Input
            type="text"
            role="searchbox"
            value={view.query}
            onChange={event => view.setQuery(event.target.value)}
            placeholder="Filter shortcuts…"
            aria-label="Filter shortcuts"
            className="h-7 pl-7 pr-6 text-[12.5px]"
          />
          {view.query && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => view.setQuery('')}
              className="absolute top-1/2 right-1 inline-grid size-5 -translate-y-1/2 cursor-pointer place-items-center rounded-(--radius-xs) text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
            >
              <XIcon size={12} />
            </button>
          )}
        </div>
      </div>

      <ShortcutList
        isMac={view.isMac}
        groups={view.groupedShortcuts}
        selectedShortcutId={view.selectedShortcutId}
        hasActiveFilters={hasActiveFilters}
        onToggle={view.toggleShortcut}
        onHover={view.setHoveredShortcutId}
        onClearFilters={view.clearAllFilters}
      />
    </section>
  );
}
