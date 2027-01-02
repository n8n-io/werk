import {Menu as MenuPrimitive} from '@base-ui/react/menu';
import {CheckIcon, ChevronDownIcon, InfoIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {DropdownMenu} from '@/components/ui/dropdown-menu';
import {
  menuCheckClass,
  menuCheckableClass,
  menuGroupClass,
  menuItemClass,
  menuItemDangerClass,
  menuLabelClass,
  menuPopupClass,
} from '@/components/ui/menu-styles';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {cn} from '@/lib/utils';

export interface SettingsOption {
  value: string;
  label: string;
  /** Shown before the label, in the menu and on the trigger when it's the chosen one. */
  icon?: ReactNode;
  /** A second, muted line under the label explaining the choice. */
  description?: string;
  /** Keep the description on one line, cut short with an ellipsis if it's too long. */
  singleLineDescription?: boolean;
  /** Tint the row as risky, e.g. a mode with no safeguards. */
  danger?: boolean;
  /** Short subtle badge shown on the right of the option label (e.g. "Claude plan" or "API key"). */
  badge?: ReactNode;
  /** More about the choice, e.g. the path it means, behind an info icon; shown in mono when it's a path. */
  hint?: string;
}

/**
 * The app's picker: a trigger whose chevron turns when open, and the shared floating menu with a check on the
 * chosen item. Variants: `filled` (a pill, for settings rows) and `ghost` (no fill until hovered, for toolbars
 * like the composer).
 */
export function SettingsSelect({
  icon,
  label,
  title,
  tooltip,
  small,
  iconOnly,
  variant = 'filled',
  align = 'end',
  value,
  onValueChange,
  disabled,
  options = [],
  groups,
  heading,
  'aria-label': ariaLabel,
  'aria-describedby': describedBy,
}: {
  /** A quiet question or title at the top of the menu. */
  heading?: string;
  icon?: ReactNode;
  label: ReactNode;
  title?: string;
  /** A short hover label (a word or two) shown as a tooltip instead of the native title. */
  tooltip?: string;
  small?: boolean;
  /** Show only the icon on the trigger; the labels stay in the menu (and the title names the choice). */
  iconOnly?: boolean;
  variant?: 'filled' | 'ghost';
  align?: 'start' | 'end';
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  options?: SettingsOption[];
  groups?: {label: string; options: SettingsOption[]}[];
  'aria-label'?: string;
  'aria-describedby'?: string;
}) {
  const chosen = [...options, ...(groups ?? []).flatMap(g => g.options)].find(
    o => o.value === value,
  );

  const choose = (next: unknown) => {
    if (typeof next === 'string') onValueChange(next);
  };

  const items = (list: SettingsOption[]) => (
    <MenuPrimitive.RadioGroup value={value} onValueChange={choose}>
      {list.map(o => (
        <MenuPrimitive.RadioItem
          key={o.value}
          value={o.value}
          // A pick is the answer: close, so the next picker opens on the first click.
          closeOnClick
          className={cn(
            menuItemClass,
            menuCheckableClass,
            o.description && 'h-auto items-start py-1.5',
            o.danger && menuItemDangerClass,
          )}
        >
          {o.icon && <OptionIcon>{o.icon}</OptionIcon>}
          {o.description ? (
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="truncate">{o.label}</span>
              <span
                className={cn(
                  'type-caption',
                  o.danger ? 'text-danger/80' : 'text-muted-ink',
                  o.singleLineDescription && 'truncate',
                )}
              >
                {o.description}
              </span>
            </span>
          ) : (
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="min-w-0 truncate">{o.label}</span>
              {o.badge &&
                (typeof o.badge === 'string' ? (
                  <span className="shrink-0 rounded-sm bg-surface-soft px-1.5 py-0.5 text-[10px] leading-none font-medium text-muted-ink ring-1 ring-hairline-soft ring-inset">
                    {o.badge}
                  </span>
                ) : (
                  o.badge
                ))}
            </span>
          )}
          {o.hint && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    aria-label={o.hint}
                    className="ml-auto flex size-4 shrink-0 items-center justify-center text-muted-ink hover:text-ink"
                  />
                }
              >
                <InfoIcon size={13} />
              </TooltipTrigger>
              <TooltipContent
                // Below and to the left, so it never covers the label it explains, even at the window's edge.
                side="bottom"
                align="end"
                className={o.hint.includes('/') ? 'font-mono' : undefined}
              >
                {o.hint}
              </TooltipContent>
            </Tooltip>
          )}
          <MenuPrimitive.RadioItemIndicator className={menuCheckClass}>
            <CheckIcon />
          </MenuPrimitive.RadioItemIndicator>
        </MenuPrimitive.RadioItem>
      ))}
    </MenuPrimitive.RadioGroup>
  );

  const trigger = (
    <MenuPrimitive.Trigger
      disabled={disabled}
      aria-describedby={describedBy}
      title={tooltip ? undefined : title}
      className={cn(
        'group/select inline-flex max-w-56 items-center gap-2 rounded-(--radius-control) text-ink transition-colors duration-(--duration-fast) outline-none',
        'focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50',
        variant === 'filled'
          ? 'bg-surface-card hover:bg-surface-strong data-popup-open:bg-surface-strong'
          : 'hover:bg-floor-hover data-popup-open:bg-selected',
        small
          ? 'h-7 pr-2 pl-1.5 type-caption'
          : 'h-8 pr-2.5 pl-2 type-small font-medium',
      )}
    >
      {(chosen?.icon ?? icon) && (
        <OptionIcon>{chosen?.icon ?? icon}</OptionIcon>
      )}
      {ariaLabel && ariaLabel !== label && (
        <span className="sr-only">{ariaLabel}</span>
      )}
      <span className={iconOnly ? 'sr-only' : 'min-w-0 truncate'}>{label}</span>
      <ChevronDownIcon
        size={14}
        className="shrink-0 text-muted-ink transition-transform duration-(--duration-fast) group-data-popup-open/select:rotate-180"
      />
    </MenuPrimitive.Trigger>
  );

  return (
    <DropdownMenu>
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger render={trigger} />
          <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
      ) : (
        trigger
      )}
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          className="isolate z-50 outline-none"
          align={align}
          sideOffset={6}
        >
          <MenuPrimitive.Popup className={menuPopupClass}>
            {heading && <div className={menuLabelClass}>{heading}</div>}
            {options.length > 0 && items(options)}
            {groups?.map((g, i) => (
              <MenuPrimitive.Group
                key={g.label}
                className={cn((i > 0 || options.length > 0) && menuGroupClass)}
              >
                <MenuPrimitive.GroupLabel className={menuLabelClass}>
                  {g.label}
                </MenuPrimitive.GroupLabel>
                {items(g.options)}
              </MenuPrimitive.Group>
            ))}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </DropdownMenu>
  );
}

/** A small tile holding an option's icon, like a swatch. */
export function OptionIcon({children}: {children: ReactNode}) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-(--radius-xs) border border-hairline bg-surface text-muted-ink">
      {children}
    </span>
  );
}
