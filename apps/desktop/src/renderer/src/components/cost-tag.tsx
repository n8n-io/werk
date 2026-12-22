import type {ReactNode} from 'react';

import {InfoIcon} from '@/components/icons';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {usdCents} from '@/lib/cost';
import {cn} from '@/lib/utils';

/** A dollar amount rounded to cents, explained by a tooltip on hover. */
export function CostTag({
  usd,
  children,
  subscription = false,
  className,
  onClick,
}: {
  usd: number;
  children: ReactNode;
  /** True when some or all of this cost ran on a subscription; shows a small info icon next to the amount. */
  subscription?: boolean;
  className?: string;
  /** Makes the amount a button, e.g. to open the cost breakdown. */
  onClick?: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={onClick ? <button type="button" /> : <span />}
        className={cn(
          'inline-flex items-center gap-1 tabular-nums',
          onClick
            ? 'cursor-pointer transition-[color] duration-(--duration-fast) ease-(--ease-out) hover:text-ink hover:underline'
            : 'cursor-default',
          className,
        )}
        onClick={
          onClick &&
          (e => {
            // Inside a <summary>, the click shouldn't also toggle it.
            e.preventDefault();
            e.stopPropagation();
            onClick();
          })
        }
      >
        <span>{usdCents(usd)}</span>
        {subscription && (
          <InfoIcon size={11} aria-hidden className="shrink-0 opacity-75" />
        )}
      </TooltipTrigger>
      <TooltipContent className={subscription ? 'max-w-64' : undefined}>
        {children}
      </TooltipContent>
    </Tooltip>
  );
}

/** Small info icon with a tooltip explaining that a subscription cost is an estimate at no extra charge. */
export function SubscriptionCostHint({
  note,
  size = 12,
  asSpan = false,
  className,
}: {
  note: string;
  size?: number;
  /** Render as a <span> when already nested inside a <button>. */
  asSpan?: boolean;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={asSpan ? <span /> : <button type="button" />}
        aria-label="About this cost estimate"
        onClick={
          asSpan
            ? undefined
            : e => {
                e.preventDefault();
                e.stopPropagation();
              }
        }
        className={cn(
          'inline-flex shrink-0 cursor-help items-center justify-center rounded-full text-muted-soft transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-ring',
          className,
        )}
      >
        <InfoIcon size={size} />
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{note}</TooltipContent>
    </Tooltip>
  );
}
