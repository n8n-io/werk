import {XIcon} from 'lucide-react';

import {cn} from '@/lib/utils';

import type {KeyboardKey} from './keyboard-map-keys';
import {
  type ShortcutEntry,
  type ShortcutFilter,
  shortcutsForKey,
} from './shortcut-catalog';
import {KeyCombo} from './shortcut-list';

function formatKeyDisplay(key: KeyboardKey): {
  top?: string;
  main: string;
} {
  if (!key.secondary) {
    return {main: key.label};
  }

  // Keep symbol on top and word below consistently across all modifiers (Shift, Enter, Ctrl, Opt, Cmd).
  const labelIsSymbol =
    key.label.length === 1 && !/^[A-Za-z0-9]$/.test(key.label);

  return labelIsSymbol
    ? {top: key.label, main: key.secondary}
    : {top: key.secondary, main: key.label};
}

function formatKeyBadge(key: KeyboardKey): string {
  const {top, main} = formatKeyDisplay(key);

  return top ? `${top} ${main}` : main;
}

export function KeyboardMap({
  entries,
  rows,
  isMac,
  filter,
  boundKeyIds,
  primaryHighlightKeyIds,
  relatedKeyIds,
  pressedKeys,
  selectedKeyId,
  selectedKey,
  activeShortcut,
  inspectedKey,
  inspectedKeyShortcuts,
  filteredCount,
  totalCount,
  onToggle,
  onHover,
  onClearSelection,
}: {
  entries: readonly ShortcutEntry[];
  rows: readonly (readonly KeyboardKey[])[];
  isMac: boolean;
  filter: ShortcutFilter;
  boundKeyIds: ReadonlySet<string>;
  primaryHighlightKeyIds: ReadonlySet<string>;
  relatedKeyIds: ReadonlySet<string>;
  pressedKeys: ReadonlySet<string>;
  selectedKeyId: string | null;
  selectedKey: KeyboardKey | null;
  activeShortcut: ShortcutEntry | null;
  inspectedKey: KeyboardKey | null;
  inspectedKeyShortcuts: readonly ShortcutEntry[];
  filteredCount: number;
  totalCount: number;
  onToggle: (key: KeyboardKey) => void;
  onHover: (keyId: string | null) => void;
  onClearSelection: () => void;
}) {
  const keyAriaLabel = (key: KeyboardKey): string => {
    const bound = shortcutsForKey(entries, key.id, isMac, filter);

    if (bound.length === 0) {
      return key.secondary ? `${key.label} (${key.secondary})` : key.label;
    }

    return `${key.label}: ${bound.map(entry => entry.label).join(', ')}`;
  };

  const renderKeyButton = (
    key: KeyboardKey,
    options?: {
      flexWidth?: number;
      compact?: boolean;
    },
  ) => {
    const isModifier = key.kind === 'modifier';
    const isBound = boundKeyIds.has(key.id);
    const isPrimary = primaryHighlightKeyIds.has(key.id);
    const isRelated = relatedKeyIds.has(key.id);
    const isPressed = pressedKeys.has(key.id);
    const display = formatKeyDisplay(key);
    const flexWidth = options?.flexWidth ?? key.width ?? 1;

    return (
      <button
        key={key.id}
        type="button"
        style={options?.compact ? undefined : {flex: `${flexWidth} 1 0`}}
        aria-label={keyAriaLabel(key)}
        aria-pressed={selectedKeyId === key.id}
        data-key={key.id}
        onClick={() => onToggle(key)}
        onMouseEnter={() => onHover(key.id)}
        onMouseLeave={() => onHover(null)}
        onFocus={() => onHover(key.id)}
        onBlur={() => onHover(null)}
        className={cn(
          'relative flex min-w-0 select-none flex-col items-center justify-center rounded-[5px] border px-1 font-sans transition-[transform,background-color,border-color,color,box-shadow] duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
          options?.compact
            ? 'h-[19px] w-full text-[10px]'
            : 'h-10 gap-0.5 py-0.5 text-[12px]',
          isModifier && !options?.compact && 'text-[11px]',
          // Unbound key: recessed and quiet
          !isBound &&
            !isPrimary &&
            'cursor-default border-hairline-soft bg-surface/30 text-muted-ink/40',
          // Bound key at rest: clean, neutral tactile keycap
          isBound &&
            !isPrimary &&
            !isRelated &&
            'cursor-pointer border-hairline bg-surface font-medium text-ink/90 shadow-[0_1px_0_var(--color-hairline-strong)] hover:border-hairline-strong hover:bg-surface-strong/70 hover:text-ink',
          // Partner key when a modifier or related key is inspected
          isRelated &&
            !isPrimary &&
            'cursor-pointer border-[color-mix(in_srgb,var(--color-primary)_45%,var(--color-hairline))] bg-[color-mix(in_srgb,var(--color-primary)_11%,var(--color-surface))] font-medium text-ink shadow-[0_1px_0_color-mix(in_srgb,var(--color-primary)_30%,var(--color-hairline-strong))]',
          // Exact active key or hovered shortcut combo
          isPrimary &&
            'translate-y-[0.5px] cursor-pointer border-cta bg-cta font-semibold text-on-cta shadow-[0_1px_0_color-mix(in_srgb,var(--color-primary)_65%,#000)]',
          isPressed && 'translate-y-[1.5px] shadow-none',
        )}
      >
        {display.top && !options?.compact && (
          <span className="text-[10px] leading-none opacity-70">
            {display.top}
          </span>
        )}
        <span className="leading-none">{display.main}</span>
      </button>
    );
  };

  const renderStatus = () => {
    if (activeShortcut) {
      return (
        <>
          <KeyCombo entry={activeShortcut} isMac={isMac} size="sm" />
          <span className="truncate font-medium text-ink">
            {activeShortcut.label}
          </span>
          <span className="hidden truncate text-muted-ink sm:inline">
            — {activeShortcut.description}
          </span>
        </>
      );
    }

    if (selectedKey) {
      return (
        <>
          <span className="inline-flex shrink-0 items-center gap-1 rounded-(--radius-xs) border border-hairline-strong bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink">
            {formatKeyBadge(selectedKey)}
          </span>
          <span className="truncate">
            Showing {filteredCount}{' '}
            {filteredCount === 1 ? 'shortcut' : 'shortcuts'}
          </span>
        </>
      );
    }

    if (inspectedKey) {
      const single =
        inspectedKeyShortcuts.length === 1 ? inspectedKeyShortcuts[0] : null;

      if (single) {
        return (
          <>
            <KeyCombo entry={single} isMac={isMac} size="sm" />
            <span className="truncate font-medium text-ink">
              {single.label}
            </span>
          </>
        );
      }

      if (inspectedKeyShortcuts.length > 1) {
        return (
          <>
            <span className="inline-flex shrink-0 items-center rounded-(--radius-xs) border border-hairline bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink">
              {formatKeyBadge(inspectedKey)}
            </span>
            <span className="truncate">
              {inspectedKeyShortcuts.length} shortcuts — click to filter
            </span>
          </>
        );
      }

      return (
        <span className="truncate">
          {formatKeyBadge(inspectedKey)} — no shortcut assigned
        </span>
      );
    }

    return (
      <span className="truncate">
        Click a key or press any shortcut to filter. Hover a row to preview its
        keys.
      </span>
    );
  };

  return (
    <section
      className="flex flex-col rounded-(--radius-card) border border-hairline bg-floor/70 p-3"
      aria-label="Interactive keyboard map"
    >
      <div className="flex flex-col gap-1.5">
        {rows.map((row, rowIndex) => {
          const isBottomRow = rowIndex === rows.length - 1;
          const upKey = isBottomRow
            ? row.find(k => k.id === 'arrow-up')
            : undefined;

          const downKey = isBottomRow
            ? row.find(k => k.id === 'arrow-down')
            : undefined;

          const stackArrows = Boolean(upKey && downKey);

          return (
            <div key={rowIndex} className="flex gap-1.5">
              {row.map(key => {
                if (stackArrows && key.id === 'arrow-down') {
                  return null;
                }

                if (stackArrows && key.id === 'arrow-up' && upKey && downKey) {
                  return (
                    <div
                      key="arrow-vertical"
                      style={{flex: '1 1 0'}}
                      className="flex min-w-0 flex-col gap-[2px]"
                    >
                      {renderKeyButton(upKey, {compact: true})}
                      {renderKeyButton(downKey, {compact: true})}
                    </div>
                  );
                }

                const flexWidth =
                  stackArrows && key.id === 'space'
                    ? (key.width ?? 5.75) + 1
                    : (key.width ?? 1);

                return renderKeyButton(key, {flexWidth});
              })}
            </div>
          );
        })}
      </div>

      {/* Fixed-height single-line status bar — never shifts layout height */}
      <div
        aria-live="polite"
        className="mt-2.5 flex h-7 items-center justify-between gap-3 border-t border-hairline-soft pt-2 type-caption text-muted-ink"
      >
        <div className="flex min-w-0 items-center gap-2 overflow-hidden">
          {renderStatus()}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {selectedKeyId || activeShortcut ? (
            <button
              type="button"
              onClick={onClearSelection}
              className="inline-flex cursor-pointer items-center gap-1 rounded-(--radius-xs) px-1.5 py-0.5 text-[11.5px] font-medium text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
            >
              <XIcon size={12} />
              Clear
            </button>
          ) : (
            <span className="tabular-nums">
              {isMac ? 'macOS' : 'Windows & Linux'} · {totalCount}
            </span>
          )}
        </div>
      </div>
    </section>
  );
}
