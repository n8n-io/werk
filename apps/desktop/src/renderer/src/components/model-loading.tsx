import type {ReactElement} from 'react';

import {cn} from '@/lib/utils';

export function Skeleton({className}: {className: string}): ReactElement {
  return (
    <span
      aria-hidden
      className={cn(
        'block rounded bg-ink/10 motion-safe:animate-thinking',
        className,
      )}
    />
  );
}

export function PendingDots({label}: {label: string}): ReactElement {
  return (
    <span className="inline-flex h-4 items-center gap-1">
      <output className="sr-only">{label}</output>
      {[0, 150, 300].map(delay => (
        <span
          key={delay}
          className="size-1 rounded-full bg-current motion-safe:animate-pulse"
          style={{animationDelay: delay + 'ms'}}
        />
      ))}
    </span>
  );
}
