import {
  SettingsCard,
  SettingsCount,
  SettingsSection,
} from '@/components/settings-group';
import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

import {
  type ShortcutEntry,
  formatAlternateKeys,
  formatShortcutKeys,
} from './shortcut-catalog';
import type {ShortcutGroup} from './use-shortcuts-view';

export function Keycaps({
  tokens,
  size,
}: {
  tokens: readonly string[];
  size: 'sm' | 'md';
}) {
  return tokens.map((token, i) => (
    <kbd
      key={`${token}-${i}`}
      className={cn(
        'inline-grid place-items-center rounded-(--radius-xs) border border-hairline-strong bg-surface-soft font-sans font-medium text-ink shadow-[0_1px_0_var(--color-hairline-strong)]',
        size === 'sm'
          ? 'h-5 min-w-5 px-1 text-[11px]'
          : 'h-6 min-w-6 px-1.5 text-[11.5px]',
      )}
    >
      {token}
    </kbd>
  ));
}

export function KeyCombo({
  entry,
  isMac,
  size = 'md',
}: {
  entry: ShortcutEntry;
  isMac: boolean;
  size?: 'sm' | 'md';
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <Keycaps tokens={formatShortcutKeys(entry, isMac)} size={size} />
      {formatAlternateKeys(entry, isMac).map(tokens => (
        <span key={tokens.join('+')} className="inline-flex items-center gap-1">
          <span className="px-0.5 type-caption text-muted-ink">or</span>
          <Keycaps tokens={tokens} size={size} />
        </span>
      ))}
    </span>
  );
}

export function ShortcutList({
  isMac,
  groups,
  selectedShortcutId,
  hasActiveFilters,
  onToggle,
  onHover,
  onClearFilters,
}: {
  isMac: boolean;
  groups: readonly ShortcutGroup[];
  selectedShortcutId: string | null;
  hasActiveFilters: boolean;
  onToggle: (entry: ShortcutEntry) => void;
  onHover: (shortcutId: string | null) => void;
  onClearFilters: () => void;
}) {
  if (groups.length === 0) {
    return (
      <div className="mt-6 flex flex-col items-center justify-center gap-2.5 rounded-(--radius-card) border border-hairline raised px-6 py-10 text-center">
        <p className="m-0 type-small text-muted-ink">
          No shortcuts match your current filter.
        </p>
        {hasActiveFilters && (
          <Button variant="outline" size="sm" onClick={onClearFilters}>
            Clear filters
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col">
      {groups.map((group, index) => (
        <SettingsSection
          key={group.id}
          className={index === 0 ? 'border-t-0 pt-5' : undefined}
          title={
            <span className="inline-flex items-baseline gap-1.5">
              <span>{group.label}</span>
              <SettingsCount>{group.items.length}</SettingsCount>
            </span>
          }
        >
          <SettingsCard className="overflow-hidden px-0 max-md:px-0">
            {group.items.map(entry => {
              const isSelected = selectedShortcutId === entry.id;

              return (
                <button
                  key={entry.id}
                  type="button"
                  data-testid={`shortcut-row-${entry.id}`}
                  aria-pressed={isSelected}
                  onClick={() => onToggle(entry)}
                  onMouseEnter={() => onHover(entry.id)}
                  onMouseLeave={() => onHover(null)}
                  onFocus={() => onHover(entry.id)}
                  onBlur={() => onHover(null)}
                  className={cn(
                    'flex w-full cursor-pointer flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-hairline-soft bg-transparent px-4 py-2.5 text-left text-ink transition-colors duration-100 last:border-b-0 hover:bg-floor-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus-ring',
                    isSelected &&
                      'bg-[color-mix(in_srgb,var(--color-primary)_10%,var(--color-surface))] hover:bg-[color-mix(in_srgb,var(--color-primary)_12%,var(--color-surface))]',
                  )}
                >
                  <span className="flex min-w-0 flex-1 basis-40 flex-col gap-0.5">
                    <span className="type-small font-medium text-ink">
                      {entry.label}
                    </span>
                    <span className="type-caption text-pretty text-muted-ink">
                      {entry.description}
                    </span>
                  </span>
                  <KeyCombo entry={entry} isMac={isMac} />
                </button>
              );
            })}
          </SettingsCard>
        </SettingsSection>
      ))}
    </div>
  );
}
