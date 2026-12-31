import type {ReactNode} from 'react';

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
          {children}
          {isText(description) ? (
            <span className="type-caption text-muted-soft">{description}</span>
          ) : (
            description
          )}
        </span>
      ) : (
        children
      )}
      {isText(rightContent) ? (
        <span className={menuMetaClass}>{rightContent}</span>
      ) : (
        rightContent
      )}
    </>
  );
}
