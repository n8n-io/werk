import {cn} from '@/lib/utils';

import type {KeyboardKey} from './keyboard-map-keys';
import {
  type ShortcutEntry,
  type ShortcutFilter,
  shortcutsForKey,
} from './shortcut-catalog';

export function KeyboardMap({
  entries,
  rows,
  isMac,
  filter,
  boundKeyIds,
  primaryKeyIds,
  highlightedKeyIds,
  pressedKeys,
  selectedKeyId,
  onToggle,
  onHover,
}: {
  entries: readonly ShortcutEntry[];
  rows: readonly (readonly KeyboardKey[])[];
  isMac: boolean;
  filter: ShortcutFilter;
  boundKeyIds: ReadonlySet<string>;
  primaryKeyIds: ReadonlySet<string>;
  highlightedKeyIds: ReadonlySet<string>;
  pressedKeys: ReadonlySet<string>;
  selectedKeyId: string | null;
  onToggle: (key: KeyboardKey) => void;
  onHover: (keyId: string | null) => void;
}) {
  const keyAriaLabel = (key: KeyboardKey): string => {
    const bound = shortcutsForKey(entries, key.id, isMac, filter);

    if (bound.length === 0) {
      return key.secondary ? `${key.label} (${key.secondary})` : key.label;
    }

    return `${key.label}: ${bound.map(entry => entry.label).join(', ')}`;
  };

  return (
    <div
      className="flex flex-col gap-1.5 rounded-(--radius-card) border border-hairline bg-surface-soft p-3.5 shadow-[inset_0_1px_3px_rgb(0_0_0/6%)]"
      role="region"
      aria-label="Interactive keyboard map"
    >
      {rows.map((row, rowIndex) => (
        <div key={rowIndex} className="flex gap-1.5">
          {row.map(key => {
            const isModifier = key.kind === 'modifier';
            const isBound = boundKeyIds.has(key.id);
            const isHighlighted = highlightedKeyIds.has(key.id);
            const isPressed = pressedKeys.has(key.id);
            const isPrimary = primaryKeyIds.has(key.id);

            return (
              <button
                key={key.id}
                type="button"
                style={{flex: `${key.width ?? 1} 1 0`}}
                aria-label={keyAriaLabel(key)}
                aria-pressed={selectedKeyId === key.id}
                data-key={key.id}
                onClick={() => onToggle(key)}
                onMouseEnter={() => onHover(key.id)}
                onMouseLeave={() => onHover(null)}
                onFocus={() => onHover(key.id)}
                onBlur={() => onHover(null)}
                className={cn(
                  'relative flex h-11 min-w-0 select-none flex-col items-center justify-center gap-0.5 rounded-(--radius-sm) border border-hairline bg-surface px-1 py-0.5 font-sans text-[12.5px] font-medium text-muted-ink shadow-[0_2px_0_var(--color-hairline-strong)] transition-[transform,background-color,border-color,color,box-shadow] duration-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring',
                  isModifier &&
                    'bg-[color-mix(in_srgb,var(--color-surface)_75%,var(--color-surface-soft))] text-[11.5px]',
                  isBound &&
                    !isHighlighted &&
                    'cursor-pointer border-[color-mix(in_srgb,var(--color-primary)_45%,var(--color-hairline))] bg-[color-mix(in_srgb,var(--color-primary)_8%,var(--color-surface))] text-ink hover:border-cta hover:bg-[color-mix(in_srgb,var(--color-primary)_16%,var(--color-surface))]',
                  !isBound && 'cursor-default',
                  isHighlighted &&
                    'translate-y-[1px] cursor-pointer border-cta bg-cta text-on-cta shadow-[0_1px_0_color-mix(in_srgb,var(--color-primary)_70%,#000),0_0_0_2px_color-mix(in_srgb,var(--color-primary)_28%,transparent)]',
                  isPressed &&
                    'translate-y-[2px] shadow-[0_0_0_var(--color-hairline-strong)]',
                )}
              >
                {isPrimary && (
                  <span
                    aria-hidden="true"
                    className={cn(
                      'absolute top-1 right-1 size-[5px] rounded-full',
                      isHighlighted ? 'bg-on-cta' : 'bg-cta',
                    )}
                  />
                )}
                <span className="leading-[1.1]">{key.label}</span>
                {key.secondary && (
                  <span className="text-[10px] leading-none opacity-75">
                    {key.secondary}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
