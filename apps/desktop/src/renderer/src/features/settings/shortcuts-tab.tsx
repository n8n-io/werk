import {SettingsHeader} from '@/components/settings-group';
import {cn} from '@/lib/utils';

import {KeyboardMap} from './keyboard-map';
import {ShortcutList} from './shortcut-list';
import {useShortcutsView} from './use-shortcuts-view';

export function ShortcutsTab({blurb}: {blurb: string}) {
  const view = useShortcutsView();

  return (
    <section data-testid="shortcuts-settings" className="flex flex-col pb-8">
      <SettingsHeader title="Keyboard shortcuts" description={blurb}>
        <div
          role="group"
          aria-label="Keyboard layout"
          className="inline-flex rounded-(--radius-sm) border border-hairline bg-surface-soft p-0.5"
        >
          <button
            type="button"
            aria-pressed={view.isMac}
            onClick={() => view.setIsMac(true)}
            className={cn(
              'cursor-pointer rounded-(--radius-xs) px-2.5 py-1 type-small font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
              view.isMac
                ? 'bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/8%)]'
                : 'bg-transparent text-muted-ink hover:text-ink',
            )}
          >
            macOS
          </button>
          <button
            type="button"
            aria-pressed={!view.isMac}
            onClick={() => view.setIsMac(false)}
            className={cn(
              'cursor-pointer rounded-(--radius-xs) px-2.5 py-1 type-small font-medium transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
              !view.isMac
                ? 'bg-surface text-ink shadow-[0_1px_2px_rgb(0_0_0/8%)]'
                : 'bg-transparent text-muted-ink hover:text-ink',
            )}
          >
            Windows
          </button>
        </div>
      </SettingsHeader>

      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Shortcut category"
          className="flex flex-wrap gap-1.5"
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
                  'inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 type-small transition-colors duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
                  selected
                    ? 'border-cta bg-[color-mix(in_srgb,var(--color-primary)_12%,var(--color-surface))] text-ink'
                    : 'border-hairline bg-surface text-muted-ink hover:border-hairline-strong hover:text-ink',
                )}
              >
                <span>{tab.label}</span>
                <span className="text-[11.5px] text-muted-ink tabular-nums">
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        <span
          aria-hidden="true"
          className="inline-flex items-center gap-1.5 type-caption text-muted-ink"
        >
          <span className="size-1.5 rounded-full bg-cta" />
          Shortcut key
        </span>
      </div>

      <KeyboardMap
        entries={view.entries}
        rows={view.rows}
        isMac={view.isMac}
        filter={view.filter}
        boundKeyIds={view.boundKeyIds}
        primaryKeyIds={view.primaryKeyIds}
        highlightedKeyIds={view.highlightedKeyIds}
        pressedKeys={view.pressedKeys}
        selectedKeyId={view.selectedKeyId}
        onToggle={view.toggleKey}
        onHover={view.setHoveredKeyId}
      />

      <ShortcutList
        isMac={view.isMac}
        inspected={view.inspectedShortcuts}
        groups={view.groupedShortcuts}
        activeIds={view.activeShortcutIds}
        onToggle={view.toggleShortcut}
        onHover={view.setHoveredShortcutId}
      />
    </section>
  );
}
