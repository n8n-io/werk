import type {MouseEvent, ReactNode} from 'react';

import {cn} from '@/lib/utils';

import {menuMetaClass} from './menu-styles';

export interface MenuRowProps {
  /** Shown before the label. */
  icon?: ReactNode;
  /** Shown at the end of the row, e.g. a count or shortcut. Plain text is muted. */
  rightContent?: ReactNode;
  /** A second line under the label. */
  description?: ReactNode;
}

const isText = (node: ReactNode): node is string | number =>
  (typeof node === 'string' && node !== '') || typeof node === 'number';

/**
 * Shows a cut-off label in full on hover, followed by the row's own title (e.g. why it's blocked), which the label's
 * title would otherwise hide.
 */
function showCutOffLabel(e: MouseEvent<HTMLElement>) {
  const label = e.currentTarget;
  const cutOff = [label, ...label.children].some(
    el => el.scrollWidth > el.clientWidth && el.clientWidth > 0,
  );
  if (!cutOff) {
    label.removeAttribute('title');
    return;
  }
  const full = label.textContent.trim();
  const rowTitle = label.closest<HTMLElement>('[role^="menuitem"]')?.title;
  label.title =
    rowTitle && rowTitle !== full ? `${full}\n${rowTitle}` : full;
}

function MenuRowLabel({
  className,
  children,
}: {
  className: string;
  children: ReactNode;
}) {
  return (
    <span className={cn('truncate', className)} onMouseEnter={showCutOffLabel}>
      {children}
    </span>
  );
}

export function MenuRowRightContent({children}: {children: ReactNode}) {
  return isText(children) ? (
    <span className={menuMetaClass}>{children}</span>
  ) : (
    children
  );
}

/** What every menu row draws inside itself: its icon, its label (the children) and what sits at its end. */
export function MenuRowContent({
  icon,
  rightContent,
  description,
  children,
}: MenuRowProps & {children?: ReactNode}) {
  return (
    <>
      {icon}
      {description ? (
        <span className="flex min-w-0 flex-1 flex-col">
          {/* A styled label is its own block, so its line height sets the line's. */}
          <MenuRowLabel className="block *:block *:truncate">
            {children}
          </MenuRowLabel>
          {isText(description) ? (
            <span className="type-caption text-muted-soft">{description}</span>
          ) : (
            description
          )}
        </span>
      ) : (
        <MenuRowLabel className="min-w-0 flex-1">{children}</MenuRowLabel>
      )}
      <MenuRowRightContent>{rightContent}</MenuRowRightContent>
    </>
  );
}
