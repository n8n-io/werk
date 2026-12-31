import {SearchIcon} from 'lucide-react';
import type {ComponentProps, ReactNode} from 'react';

import {cn} from '@/lib/utils';

import {MenuRowRightContent, type MenuRowProps} from './menu-row';
import {
  floatShadowClass,
  menuFooterClass,
  menuItemClass,
  menuLabelClass,
  menuMetaClass,
  menuNoteClass,
  menuSearchClass,
  menuSearchInputClass,
} from './menu-styles';

/**
 * The parts of a command picker (search on top, quiet section labels, compact rows, key hints below), shared by the
 * branch picker, SearchSelect's command look and any popover list. Menus and selects get the same look from
 * menu-styles.ts.
 */

/** Classes for a PopoverContent that holds a command picker. */
export const commandPanelClass = cn(
  'w-85 gap-0 overflow-hidden rounded-(--radius-md) border border-hairline bg-surface p-0 text-ink ring-0',
  floatShadowClass,
);

export function CommandSearch({className, ...props}: ComponentProps<'input'>) {
  return (
    <div className={menuSearchClass}>
      <SearchIcon />
      <input
        dir="auto"
        spellCheck={false}
        aria-label={props.placeholder}
        className={cn(menuSearchInputClass, className)}
        {...props}
      />
    </div>
  );
}

export function CommandLabel({className, ...props}: ComponentProps<'p'>) {
  return <p className={cn(menuLabelClass, className)} {...props} />;
}

export function CommandNote({className, ...props}: ComponentProps<'p'>) {
  return <p className={cn(menuNoteClass, className)} {...props} />;
}

/** A row; `active` marks the keyboard-highlighted one. */
export function CommandItem({
  active,
  className,
  icon,
  rightContent,
  children,
  ...props
}: ComponentProps<'button'> &
  Pick<MenuRowProps, 'icon' | 'rightContent'> & {active?: boolean}) {
  return (
    <button
      type="button"
      data-active={active ? '' : undefined}
      className={cn(menuItemClass, 'cursor-pointer data-disabled:cursor-default', className)}
      {...props}
    >
      {icon}
      {children}
      <MenuRowRightContent>{rightContent}</MenuRowRightContent>
    </button>
  );
}

export function CommandMeta({className, ...props}: ComponentProps<'span'>) {
  return <span className={cn(menuMetaClass, className)} {...props} />;
}

/** Key hints, e.g. keys={[['↵', 'Switch'], ['esc', 'Close']]}. */
export function CommandFooter({
  keys,
  right,
  className,
}: {
  keys: [key: ReactNode, label: ReactNode][];
  right?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn(menuFooterClass, 'items-center', className)}>
      {keys.map(([key, label], i) => (
        <KeyHint key={i} k={key}>
          {label}
        </KeyHint>
      ))}
      {right && (
        <span className="ml-auto flex items-center gap-1.5">{right}</span>
      )}
    </div>
  );
}

export function KeyHint({k, children}: {k: ReactNode; children: ReactNode}) {
  return (
    <span>
      <span className="font-medium text-body-strong">{k}</span> {children}
    </span>
  );
}
