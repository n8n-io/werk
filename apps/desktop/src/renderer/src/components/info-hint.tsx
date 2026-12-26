import type {ReactNode} from 'react';

import {InfoIcon} from '@/components/icons';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';

/** An info icon that shows supporting text on hover or focus, e.g. next to a section title. */
export function InfoHint({
  children,
  size = 14,
  label = 'More info',
  contentClassName,
}: {
  children: ReactNode;
  size?: number;
  label?: string;
  contentClassName?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={label}
        className="inline-flex shrink-0 cursor-help items-center justify-center rounded-full p-0.75 text-muted-ink transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring"
      >
        <InfoIcon size={size} />
      </TooltipTrigger>
      <TooltipContent className={contentClassName}>{children}</TooltipContent>
    </Tooltip>
  );
}
