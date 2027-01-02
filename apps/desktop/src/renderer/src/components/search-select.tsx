import {Combobox} from '@base-ui/react/combobox';
import {CheckIcon, ChevronDownIcon, SearchIcon} from 'lucide-react';
import {type ReactNode, useMemo} from 'react';

import {ComboboxRoot} from '@/components/ui/combobox';
import {
  menuCheckClass,
  menuMetaClass,
  menuSearchClass,
  menuSearchInputClass,
} from '@/components/ui/menu-styles';
import {
  selectGroupClass,
  selectIconClass,
  selectItemClass,
  selectLabelClass,
  selectListClass,
  selectPopupClass,
  selectTriggerClass,
} from '@/components/ui/select';
import {cn} from '@/lib/utils';

export interface SearchSelectOption {
  value: string;
  label: string;
  /** Stays in the list whatever the search, e.g. a fallback like "Custom endpoint". */
  alwaysShown?: boolean;
  /** Shown before the label, e.g. a branch icon. */
  icon?: ReactNode;
  /** A second, muted line under the label explaining the choice. */
  description?: string;
  /** Muted text after the label, e.g. "default" or an age. */
  meta?: string;
}

export interface SearchSelectGroup {
  /** Omit for options that lead the list without a heading. */
  label?: string;
  options: SearchSelectOption[];
}

/** A select with a search box at the top of its list, for long lists like providers. */
export function SearchSelect({
  id,
  value,
  onValueChange,
  onOpenChange,
  groups,
  placeholder = 'Select…',
  searchPlaceholder = 'Search…',
  emptyText = 'No matches.',
  className,
  look = 'select',
  variant = 'outline',
  align = 'start',
  disabled = false,
  'aria-label': ariaLabel,
}: {
  id?: string;
  value: string;
  onValueChange: (value: string) => void;
  onOpenChange?: (open: boolean) => void;
  groups: SearchSelectGroup[];
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  className?: string;
  /** 'command' gives the popup the branch picker's fixed width instead of the trigger's. */
  look?: 'select' | 'command';
  /** 'filled' matches SettingsSelect's pill trigger for settings rows. */
  variant?: 'outline' | 'filled';
  align?: 'start' | 'end';
  disabled?: boolean;
  'aria-label'?: string;
}) {
  const command = look === 'command';
  const filled = variant === 'filled';
  const items = useMemo(
    () =>
      groups.map((g, i) => ({
        value: g.label ?? `group-${i}`,
        label: g.label,
        items: g.options,
      })),
    [groups],
  );

  const selected = useMemo(
    () => groups.flatMap(g => g.options).find(o => o.value === value) ?? null,
    [groups, value],
  );

  return (
    <ComboboxRoot
      items={items}
      value={selected}
      disabled={disabled}
      onOpenChange={onOpenChange}
      onValueChange={(option: SearchSelectOption | null) =>
        option && onValueChange(option.value)
      }
      isItemEqualToValue={(
        item: SearchSelectOption,
        current: SearchSelectOption,
      ) => item.value === current.value}
      filter={(option: SearchSelectOption, query) => {
        const q = query.trim().toLowerCase();

        return (
          option.alwaysShown ||
          [option.label, option.description].some(field =>
            field?.toLowerCase().includes(q),
          )
        );
      }}
      autoHighlight
    >
      <Combobox.Trigger
        id={id}
        disabled={disabled}
        aria-label={ariaLabel}
        className={cn(
          'group/select-trigger h-8',
          filled
            ? 'inline-flex max-w-60 items-center gap-2 rounded-(--radius-control) bg-surface-card pr-2.5 pl-2 type-small font-medium text-ink transition-colors duration-(--duration-fast) outline-none hover:bg-surface-strong focus-visible:outline-2 focus-visible:outline-ring data-popup-open:bg-surface-strong disabled:opacity-50'
            : selectTriggerClass,
          className,
        )}
      >
        <span className="min-w-0 flex-1 truncate text-left">
          <Combobox.Value placeholder={placeholder} />
        </span>
        <ChevronDownIcon
          size={filled ? 14 : undefined}
          className={cn(
            filled
              ? 'shrink-0 text-muted-ink transition-transform duration-(--duration-fast) group-data-popup-open/select-trigger:rotate-180'
              : selectIconClass,
          )}
        />
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner
          align={align}
          sideOffset={filled ? 6 : 4}
          className="isolate z-50"
        >
          <Combobox.Popup
            className={cn(
              selectPopupClass,
              'flex min-w-60 max-w-[calc(100vw-2rem)] flex-col',
              command && 'w-85',
            )}
            aria-label={placeholder}
          >
            <div className={cn(menuSearchClass, 'shrink-0')}>
              <SearchIcon />
              <Combobox.Input
                placeholder={searchPlaceholder}
                spellCheck={false}
                className={menuSearchInputClass}
              />
            </div>
            <Combobox.Empty className="px-3 py-6 text-center type-small text-muted-soft empty:hidden">
              {emptyText}
            </Combobox.Empty>
            <Combobox.List
              className={cn(selectListClass, 'min-h-0 empty:hidden')}
            >
              {(group: (typeof items)[number]) => (
                <Combobox.Group
                  key={group.value}
                  items={group.items}
                  className={selectGroupClass}
                >
                  {group.label && (
                    <Combobox.GroupLabel className={selectLabelClass}>
                      {group.label}
                    </Combobox.GroupLabel>
                  )}
                  <Combobox.Collection>
                    {(option: SearchSelectOption) => (
                      <Combobox.Item
                        key={option.value}
                        value={option}
                        className={cn(
                          selectItemClass,
                          option.description && 'h-auto items-start py-1.5',
                        )}
                      >
                        {option.icon}
                        {option.description ? (
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate">{option.label}</span>
                            <span className="type-caption text-muted-ink">
                              {option.description}
                            </span>
                          </span>
                        ) : (
                          <span className="min-w-0 flex-1 truncate">
                            {option.label}
                          </span>
                        )}
                        {option.meta && (
                          <span className={menuMetaClass}>{option.meta}</span>
                        )}
                        <Combobox.ItemIndicator className={menuCheckClass}>
                          <CheckIcon />
                        </Combobox.ItemIndicator>
                      </Combobox.Item>
                    )}
                  </Combobox.Collection>
                </Combobox.Group>
              )}
            </Combobox.List>
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </ComboboxRoot>
  );
}
