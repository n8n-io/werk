import type {ReactNode} from 'react';

import {ChevronDownIcon} from '@/components/icons';
import {cn} from '@/lib/utils';

const BUTTON =
  // Icon only, so it reads as the list's end rather than one more row; set apart by shape, not by a brighter grey.
  // muted-soft is the quietest AA-safe grey (6.7:1 dark, 5.2:1 light). A 24px target, a tooltip and a focus ring.
  '-mx-1 flex size-6 cursor-pointer items-center justify-center rounded-(--radius-sm) text-muted-soft outline-none hover:bg-floor-hover hover:text-ink focus-visible:outline-2 focus-visible:outline-focus-ring';

/**
 * The end of a paged sidebar list: a chevron down shows `more` more, a chevron up goes back to the first page. No
 * words on screen; the tooltip and a screen reader say what each does.
 */
export function MoreFewer({
  more,
  fewer,
  onMore,
  onFewer,
  noun = 'threads',
  className,
}: {
  /** How many the next page adds; 0 hides the chevron down. */
  more: number;
  /** Whether more than the first page shows. */
  fewer: boolean;
  onMore: () => void;
  onFewer: () => void;
  /** Plural noun used in screen-reader labels (defaults to `"threads"`). */
  noun?: string;
  className?: string;
}): ReactNode {
  if (more <= 0 && !fewer) return null;

  return (
    <div className={cn('mb-1 flex items-center gap-2', className)}>
      {more > 0 && (
        <button
          type="button"
          className={BUTTON}
          aria-label={`Show ${more} more ${noun}`}
          title={`Show ${more} more`}
          onClick={onMore}
        >
          <ChevronDownIcon size={14} aria-hidden />
        </button>
      )}
      {fewer && (
        <button
          type="button"
          className={BUTTON}
          aria-label={`Show fewer ${noun}`}
          title="Show fewer"
          onClick={onFewer}
        >
          {/* The app's usual show-more chevron, turned up for less. */}
          <ChevronDownIcon size={14} aria-hidden className="rotate-180" />
        </button>
      )}
    </div>
  );
}
