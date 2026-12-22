import {cn} from '@/lib/utils';

/** Neutral mention-style tag chip for quoted excerpts in both the composer tray and sent comment cards. */
export const QUOTE_TAG =
  'inline-block max-w-full truncate rounded-[6px] bg-ink/8 px-1.5 py-[1px] text-muted-ink shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-ink)_12%,transparent)]';

/**
 * Numbered teardrop pin shared by transcript margin markers, the composer tray, and sent comment cards.
 * Matches artefact comment pins in shape, staying neutral at rest and warming gently when linked.
 */
export function CommentPin({
  n,
  active = false,
  size = 'sm',
}: {
  n: number;
  active?: boolean;
  size?: 'xs' | 'sm';
}) {
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center rounded-[50%_50%_50%_3px] leading-none font-semibold tabular-nums transition-all duration-150',
        size === 'xs' ? 'size-[18px] text-[9.5px]' : 'size-5 text-[10px]',
        active
          ? 'scale-105 bg-success-ink/20 text-success-ink ring-1 ring-success-ink/50'
          : 'bg-surface-strong text-muted-ink ring-1 ring-hairline',
      )}
    >
      {n}
    </span>
  );
}

/**
 * Stacked teardrop silhouette used in the transcript margin when multiple comments share a line.
 * Shows the active comment's number when linked from the tray, or the first comment's number at rest.
 */
export function CommentPinStack({
  n,
  count,
  active = false,
}: {
  n: number;
  count: number;
  active?: boolean;
}) {
  return (
    <span className="relative inline-grid place-items-center">
      {count >= 3 && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 translate-x-[4px] -translate-y-[3px] rounded-[50%_50%_50%_3px] bg-surface/70 ring-1 ring-hairline/60"
        />
      )}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-0 translate-x-[2px] -translate-y-[1.5px] rounded-[50%_50%_50%_3px] bg-surface ring-1 ring-hairline/90"
      />
      <span className="relative">
        <CommentPin n={n} active={active} size="xs" />
      </span>
    </span>
  );
}
