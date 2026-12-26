import {cn} from '@/lib/utils';

export type StatusTone = 'good' | 'bad' | 'warn' | 'idle';

const RING: Record<StatusTone, string> = {
  good: 'bg-success-ink/20',
  bad: 'bg-error-ink/20',
  warn: 'bg-warning-ink/20',
  idle: 'bg-ink/10',
};

const DOT: Record<StatusTone, string> = {
  good: 'bg-success-ink/70',
  bad: 'bg-error-ink/70',
  warn: 'bg-warning-ink/70',
  idle: 'bg-ink/30',
};

/** The ringed dot every connection in settings uses for its state: providers, MCP servers. */
export function StatusDot({
  tone,
  pulse,
  className,
}: {
  tone: StatusTone;
  pulse?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        'flex size-3 shrink-0 items-center justify-center rounded-full',
        RING[tone],
        pulse && 'animate-pulse',
        className,
      )}
    >
      <span className={cn('size-1.5 rounded-full', DOT[tone])} />
    </span>
  );
}
