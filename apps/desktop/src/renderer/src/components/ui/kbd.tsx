import type {ComponentProps} from 'react';

import {cn} from '@/lib/utils';

/** Compact keyboard shortcut cap shared across cards, tooltips, and dialogs. */
export function Kbd({className, ...props}: ComponentProps<'kbd'>) {
  return (
    <kbd
      data-slot="kbd"
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-(--radius-xs) border border-hairline bg-surface px-1 font-sans text-[10.5px] font-medium text-muted-ink tabular-nums',
        className,
      )}
      {...props}
    />
  );
}
