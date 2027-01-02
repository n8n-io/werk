import {
  ChevronDownIcon,
  LoaderIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  SparklesIcon,
  SquareIcon,
} from 'lucide-react';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {host} from '@/lib/host';
import {useOverlayBackStep} from '@/lib/use-back-steps';
import {cn} from '@/lib/utils';

import {Inline} from './ask-card';
import {SEVERITY} from './severity';
import type {ReviewApi} from './use-review';

const POPOVER =
  'absolute top-full right-0 z-50 mt-1 w-[min(380px,calc(100vw-2rem))] overflow-hidden rounded-(--radius-card) border border-hairline bg-surface shadow-(--shadow-md)';

/** How many of its latest steps the popover shows while it runs. */
const STEPS_SHOWN = 6;

/**
 * The toolbar action that starts an agent review: the full agent, in a hidden thread of its own, reads the changes
 * and leaves findings on their lines in the Files view. The popover shows what it's doing, and links to its thread.
 */
export function AgentReview({
  review,
  disabled,
  target,
  className,
}: {
  review: ReviewApi;
  disabled: boolean;
  /** What the agent will review, e.g. "PR #95" or "branch". Omit for uncommitted changes. */
  target?: string;
  /** For its button, e.g. to sit in the toolbar's group of actions. */
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  useOverlayBackStep(open, () => setOpen(false));
  const {reviewing, findings, findingsStale, agentReview: run} = review;

  const toDecide = (findings?.findings ?? []).filter(
    f => f.severity !== 'good' && !f.decision,
  );

  const worst = (['must', 'should', 'nit'] as const).find(s =>
    toDecide.some(f => f.severity === s),
  );

  const start = () => {
    setOpen(false);
    review.runReview();
  };

  const actionLabel = target
    ? target.startsWith('PR ')
      ? 'Review PR with agent'
      : `Review ${target} with agent`
    : 'Review with agent';

  const actionHint =
    review.reviewError ??
    `Have the agent review ${target ? (target.startsWith('PR ') ? target : `this ${target}`) : 'these changes'} and leave findings on the diff`;

  // Never run: one clear action naming what the agent will review.
  if (!run && !reviewing)
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="sm"
              className={cn('shrink-0 text-muted-ink', className)}
              disabled={disabled}
              aria-label={actionLabel}
              onClick={start}
            />
          }
        >
          <SparklesIcon size={14} />
          {/* In a short toolbar, the icon alone. */}
          <span className="hidden @5xl/toolbar:inline">{actionLabel}</span>
        </TooltipTrigger>
        <TooltipContent side="bottom">{actionHint}</TooltipContent>
      </Tooltip>
    );

  const label = reviewing
    ? 'Reviewing…'
    : run?.status === 'failed'
      ? 'Review failed'
      : toDecide.length > 0
        ? `${toDecide.length} ${toDecide.length === 1 ? 'finding' : 'findings'}`
        : findings?.findings.length
          ? 'All decided'
          : // Cut off before it found anything isn't a clean bill.
            run?.status === 'stopped'
            ? 'Review stopped'
            : 'Nothing flagged';

  const steps = run?.activity.slice(-STEPS_SHOWN) ?? [];

  return (
    <div className="relative h-full shrink-0">
      <Button
        variant="ghost"
        size="sm"
        className={cn('text-muted-ink', className)}
        title={label}
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        {reviewing ? (
          <LoaderIcon size={14} className="animate-spin" />
        ) : (
          <span
            className={cn(
              'size-1.5 rounded-full',
              run?.status === 'failed'
                ? 'bg-error-ink'
                : worst
                  ? SEVERITY[worst].dot
                  : run?.status === 'done'
                    ? 'bg-success-ink'
                    : 'bg-muted-ink',
            )}
          />
        )}
        {/* In a short toolbar, the dot or spinner alone; the label stays in the title. */}
        <span className="hidden @5xl/toolbar:inline">{label}</span>
        <ChevronDownIcon size={14} />
      </Button>
      {open && (
        <>
          <button
            type="button"
            aria-label="Close"
            className="fixed inset-0 z-40 cursor-default"
            onClick={() => setOpen(false)}
          />
          <div className={POPOVER}>
            <div className="flex items-center gap-2 border-b border-hairline px-3 py-2">
              <SparklesIcon size={14} className="text-attention-ink" />
              <span className="type-body-strong text-ink">
                {target ? `Agent review · ${target}` : 'Agent review'}
              </span>
            </div>
            <div className="p-3 type-small text-body">
              {reviewing ? (
                steps.length === 0 ? (
                  <p className="flex items-center gap-2 text-ink">
                    <LoaderIcon size={12} className="shrink-0 animate-spin" />
                    Starting…
                  </p>
                ) : (
                  <ol className="flex flex-col gap-1.5">
                    {steps.map((s, i) => {
                      const last = i === steps.length - 1;

                      return (
                        <li
                          // Steps repeat ("Ran pnpm test" twice), so the place is part of the key.
                          key={`${i}-${s}`}
                          className={cn(
                            'flex items-center gap-2',
                            last ? 'text-ink' : 'text-muted-ink',
                          )}
                        >
                          {last ? (
                            <LoaderIcon
                              size={12}
                              className="shrink-0 animate-spin"
                            />
                          ) : (
                            <span className="mx-[3px] size-1.5 shrink-0 rounded-full bg-muted-soft" />
                          )}
                          <span className="truncate" title={s}>
                            {s}
                          </span>
                        </li>
                      );
                    })}
                  </ol>
                )
              ) : (
                <>
                  {findingsStale && (
                    <p className="mb-2 type-caption text-muted-ink">
                      The files changed since this review.
                    </p>
                  )}
                  {review.reviewError ? (
                    <p className="leading-relaxed text-error-ink">
                      {review.reviewError}
                    </p>
                  ) : run?.status === 'stopped' ? (
                    <p className="leading-relaxed">
                      {run.error ?? 'Stopped before it finished.'}
                    </p>
                  ) : findings?.summary ? (
                    <p className="leading-relaxed">
                      <Inline text={findings.summary} />
                    </p>
                  ) : null}
                  {(findings?.findings.length ?? 0) > 0 && (
                    <p className="mt-2 type-caption text-muted-ink">
                      Findings are on their lines below. Add the ones you agree
                      with to your review.
                    </p>
                  )}
                </>
              )}
            </div>
            <div className="flex items-center gap-2 border-t border-hairline px-3 py-2">
              {run && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="mr-auto text-muted-ink"
                  onClick={() => {
                    setOpen(false);
                    void host.openThread(run.reviewThreadId);
                  }}
                >
                  <MessageSquareTextIcon size={14} />
                  Open transcript
                </Button>
              )}
              {reviewing ? (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  onClick={review.stopReview}
                >
                  <SquareIcon size={12} />
                  Stop
                </Button>
              ) : (
                <Button
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  disabled={disabled}
                  onClick={start}
                >
                  <RefreshCwIcon size={14} />
                  Review again
                </Button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
