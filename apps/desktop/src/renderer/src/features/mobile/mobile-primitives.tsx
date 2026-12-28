import {CloudIcon, LaptopIcon} from 'lucide-react';
import {memo, type ReactNode} from 'react';

import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

import type {ThreadOrigin} from './mobile-types';

/** Sticky section header for full-bleed mobile lists. */
export const SectionHeader = memo(function SectionHeader({
  label,
  count,
  right,
}: {
  label: string;
  count?: number;
  right?: ReactNode;
}) {
  return (
    <div className="sticky top-0 z-[5] flex items-center justify-between border-b border-hairline-soft/60 bg-surface/95 px-4 py-1.5 backdrop-blur-sm">
      <div className="flex min-w-0 items-center gap-1.5">
        <h2 className="truncate text-[11px] font-semibold tracking-[0.04em] text-muted-ink uppercase">
          {label}
        </h2>
        {count !== undefined && (
          <span className="shrink-0 text-[11px] font-medium text-muted-soft tabular-nums">
            {count}
          </span>
        )}
      </div>
      {right}
    </div>
  );
});

/** Touch-friendly triage filter pill (min 34px hit height). */
export const FilterChip = memo(function FilterChip({
  label,
  count,
  active,
  dot,
  onClick,
}: {
  label: string;
  count?: number;
  active: boolean;
  dot?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        'flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-[12.5px] font-medium transition-colors',
        active
          ? 'bg-ink text-surface'
          : 'bg-floor text-muted-ink hover:bg-floor-hover hover:text-ink',
      )}
    >
      {dot && !active && <span className={cn('shrink-0', dot)} />}
      <span>{label}</span>
      {count !== undefined && count > 0 && (
        <span
          className={cn(
            'text-[11px] tabular-nums',
            active ? 'text-surface/75' : 'text-muted-soft',
          )}
        >
          {count}
        </span>
      )}
    </button>
  );
});

/** Borderless recessed segmented control for Cloud / Local threads. */
export const ThreadOriginFilter = memo(function ThreadOriginFilter({
  origin,
  cloudCount,
  localCount,
  cloudDot,
  localDot,
  onChange,
}: {
  origin: ThreadOrigin;
  cloudCount: number;
  localCount: number;
  cloudDot: string | null;
  localDot: string | null;
  onChange: (origin: ThreadOrigin) => void;
}) {
  return (
    <div
      role="tablist"
      tabIndex={-1}
      aria-label="Thread location"
      onKeyDown={moveTabFocus}
      className="flex items-center rounded-[10px] bg-floor p-[3px]"
    >
      {(
        [
          {
            id: 'cloud',
            label: 'Cloud',
            count: cloudCount,
            dot: cloudDot,
            Icon: CloudIcon,
          },
          {
            id: 'local',
            label: 'Local',
            count: localCount,
            dot: localDot,
            Icon: LaptopIcon,
          },
        ] as const
      ).map(({id, label, count, dot, Icon}) => {
        const active = origin === id;

        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onChange(id)}
            className={cn(
              'flex h-[34px] flex-1 items-center justify-center gap-1.5 rounded-[7px] text-[12.5px] font-medium transition-all',
              active
                ? 'bg-surface text-ink shadow-(--shadow-sm)'
                : 'text-muted-ink hover:text-ink',
            )}
          >
            <Icon size={13} strokeWidth={2} />
            <span>{label}</span>
            {count > 0 && (
              <span
                className={cn(
                  'text-[11px] tabular-nums',
                  active ? 'text-muted-ink' : 'text-muted-soft',
                )}
              >
                {count}
              </span>
            )}
            {dot && !active && <span className={dot} />}
          </button>
        );
      })}
    </div>
  );
});

/** Bottom navigation tab button with 48px+ touch target and active pill indicator. */
export const BottomTabButton = memo(function BottomTabButton({
  icon,
  label,
  active,
  dot,
  badge,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  active: boolean;
  dot?: string | null;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex flex-1 flex-col items-center justify-center gap-0.5 py-2 transition-colors',
        active ? 'text-ink' : 'text-muted-ink',
      )}
    >
      <span
        className={cn(
          'relative flex h-7 w-12 items-center justify-center rounded-full transition-colors',
          active && 'bg-floor',
        )}
      >
        {icon}
        {dot && (
          <span
            className={cn('absolute top-0.5 right-2 ring-2 ring-surface', dot)}
          />
        )}
        {badge !== undefined && badge > 0 && !dot && (
          <span className="absolute -top-0.5 right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full bg-ink px-1 text-[9.5px] font-semibold text-surface ring-2 ring-surface tabular-nums">
            {badge > 99 ? '99+' : badge}
          </span>
        )}
      </span>
      <span
        className={cn(
          'text-[10.5px] leading-none',
          active ? 'font-semibold text-ink' : 'font-medium text-muted-ink',
        )}
      >
        {label}
      </span>
    </button>
  );
});
