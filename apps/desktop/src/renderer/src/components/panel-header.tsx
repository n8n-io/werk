import type {ComponentProps, ReactNode} from 'react';

import {moveTabFocus} from '@/lib/tab-keys';
import {cn} from '@/lib/utils';

/**
 * The top of a right-panel tab, the same in every tab: its title (and a count) with icon actions on one 40px row, then
 * any lines and sub-tabs the tab needs, over a hairline.
 */
export function PanelHeader({
  title,
  count,
  actions,
  children,
}: {
  /** A string is drawn as the title; a node (a branch picker) stands in its place. */
  title: ReactNode;
  count?: number;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="shrink-0 border-b border-hairline-soft px-3">
      <div className="flex h-10 items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {typeof title === 'string' ? (
            <span className="truncate text-[13px] font-semibold text-ink">
              {title}
            </span>
          ) : (
            title
          )}
          {count !== undefined && count > 0 && (
            <span className="font-mono text-[11px] text-muted-soft tabular-nums">
              {count}
            </span>
          )}
        </div>
        {actions && (
          <div className="-mr-1 flex shrink-0 items-center gap-0.5">
            {actions}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

/** An icon button in a panel's header. */
export function PanelAction({className, ...props}: ComponentProps<'button'>) {
  return (
    <button
      type="button"
      className={cn(
        'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-soft hover:bg-floor-hover hover:text-ink disabled:cursor-not-allowed disabled:opacity-40 data-popup-open:bg-floor-hover data-popup-open:text-ink',
        className,
      )}
      {...props}
    />
  );
}

export interface PanelSubTab<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
  /** Drawn after the label, e.g. a PR's check status. */
  extra?: ReactNode;
}

/** A tab's own underline tabs, at the foot of its header. */
export function PanelSubTabs<T extends string>({
  value,
  onChange,
  tabs,
}: {
  value: T;
  onChange: (id: T) => void;
  tabs: readonly PanelSubTab<T>[];
}) {
  return (
    <div
      className="flex items-center gap-5"
      role="tablist"
      tabIndex={-1}
      aria-label="Panel views"
      onKeyDown={moveTabFocus}
    >
      {tabs.map(t => (
        <button
          key={t.id}
          type="button"
          role="tab"
          tabIndex={value === t.id ? 0 : -1}
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            'relative flex cursor-pointer items-center gap-1.5 pt-0.5 pb-2 text-[12px] font-medium transition-colors',
            value === t.id ? 'text-ink' : 'text-muted-soft hover:text-ink',
          )}
        >
          <span>{t.label}</span>
          {t.extra}
          {t.count !== undefined && (
            <span className="font-mono text-[11px] tabular-nums opacity-70">
              {t.count}
            </span>
          )}
          {value === t.id && (
            <span className="absolute right-0 bottom-0 left-0 h-[2px] rounded-full bg-ink" />
          )}
        </button>
      ))}
    </div>
  );
}

/** What a tab shows with nothing in it: a line saying so, a line on what would appear, and maybe a button to add one. */
export function PanelEmpty({
  title,
  children,
  action,
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: {label: string; onClick: () => void};
}) {
  return (
    <div className="flex flex-col items-center justify-center px-4 py-10 text-center">
      <p className="text-[12px] font-medium text-ink">{title}</p>
      {children && (
        <p className="mt-1 text-[11px] leading-relaxed text-muted-soft">
          {children}
        </p>
      )}
      {action && (
        <button
          type="button"
          onClick={action.onClick}
          className="mt-3 cursor-pointer rounded-(--radius-xs) bg-selected px-2.5 py-1 text-[11.5px] font-medium text-ink hover:bg-floor-hover"
        >
          {action.label}
        </button>
      )}
    </div>
  );
}
