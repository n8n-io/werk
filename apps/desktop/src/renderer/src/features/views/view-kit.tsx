// The subagent card's parts, made generic for views: header (icon, title, "· meta", quiet right side), an inset panel
// of bands split by soft hairlines, rows with a leading mark or tile, a title and grey line, quiet values on the right,
// and a chevron that opens details under a 42px indent. Matches features/transcript/agent-row.tsx so views and
// subagents read as one family.
import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  type LucideIcon,
} from 'lucide-react';
import {type ReactNode, useLayoutEffect, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {cn} from '@/lib/utils';

import {RAIL_TONE, TONE_TEXT, type Tone} from './view-shared';

/** Marks in text: " · " as a quiet dot, " → " as a quiet arrow, ^x^ raised ("+1" day), `code`, and a quiet ★. */
export function Inline({text}: {text: string}): ReactNode {
  return text.split(/(`[^`]+`|\^[^^]+\^| → | · |★)/g).map((part, i) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2)
      return (
        <code key={i} className="font-mono text-[0.92em]">
          {part.slice(1, -1)}
        </code>
      );
    if (part.startsWith('^') && part.endsWith('^') && part.length > 2)
      return (
        <sup
          key={i}
          className="ml-0.5 text-[9.5px] font-normal text-muted-soft"
        >
          {part.slice(1, -1)}
        </sup>
      );
    if (part === ' → ')
      return (
        <ArrowRightIcon
          key={i}
          aria-label="to"
          className="mx-1 inline size-[0.85em] -translate-y-px text-muted-soft"
        />
      );
    if (part === ' · ')
      return (
        <span key={i} aria-hidden className="mx-1 text-muted-soft">
          ·
        </span>
      );
    if (part === '★')
      return (
        <span key={i} className="mr-0.5 text-muted-soft">
          ★
        </span>
      );

    return part;
  });
}

export function Card({
  icon: Icon,
  title,
  meta,
  right,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  meta?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="w-full max-w-[780px] overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
      <div className="flex items-start gap-2.5 px-4 py-2.5 type-small font-medium text-ink">
        <Icon size={14} className="mt-[3px] shrink-0 text-muted-ink" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="max-w-full min-w-0 truncate">{title}</span>
          {meta && (
            <span className="max-w-full min-w-0 truncate text-[11.5px] font-normal text-muted-soft">
              {meta}
            </span>
          )}
        </div>
        {right && (
          <span className="ml-auto flex shrink-0 items-center gap-2 pt-px type-caption font-normal text-muted-soft">
            {right}
          </span>
        )}
      </div>
      {children}
    </div>
  );
}

/** The inset surface a card's content sits on. */
export function Panel({children}: {children: ReactNode}) {
  return (
    <div className="@container mx-2 mb-2 overflow-hidden rounded-[12px] border border-hairline-soft bg-surface">
      {children}
    </div>
  );
}

/** A band inside the panel; bands after the first get a soft hairline. */
export function Band({
  children,
  flush,
}: {
  children: ReactNode;
  flush?: boolean;
}) {
  return (
    <div
      className={cn(
        '[&+&]:border-t [&+&]:border-hairline-soft',
        !flush && 'px-3.5 py-3',
      )}
    >
      {children}
    </div>
  );
}

/** A caption line heading a group of rows ("In Progress 2"). */
export function Group({label, count}: {label: string; count?: number}) {
  return (
    <li className="flex items-center gap-1.5 bg-surface-soft/60 px-4 py-1.5 type-caption font-medium text-muted-soft [&+*]:border-t [&+*]:border-hairline-soft [*+&]:border-t [*+&]:border-hairline-soft">
      {label}
      {count !== undefined && (
        <span className="font-normal tabular-nums">{count}</span>
      )}
    </li>
  );
}

export function Row({
  lead,
  railTone,
  aligned,
  reserveAction,
  title,
  qualifier,
  tag,
  sub,
  value,
  valueSub,
  valueTone,
  quiet,
  open: startOpen = false,
  action,
  onPress,
  children,
}: {
  lead?: ReactNode;
  railTone?: Tone;
  aligned?: boolean;
  reserveAction?: boolean;
  title: ReactNode;
  qualifier?: ReactNode;
  tag?: ReactNode;
  sub?: ReactNode;
  value?: ReactNode;
  valueSub?: ReactNode;
  valueTone?: Tone;
  quiet?: boolean;
  open?: boolean;
  action?: ReactNode;
  onPress?: () => void;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(startOpen);
  const [subClipped, setSubClipped] = useState(false);
  const subRef = useRef<HTMLSpanElement>(null);
  const hasChildren = Boolean(children);
  const expandable = hasChildren || (Boolean(sub) && !onPress && subClipped);
  const clickable = expandable || Boolean(onPress);

  useLayoutEffect(() => {
    const el = subRef.current;

    if (!el) {
      setSubClipped(false);

      return;
    }

    const measure = () => {
      if (open) return;
      setSubClipped(el.scrollHeight > el.clientHeight + 1);
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);

    return () => ro.disconnect();
  }, [sub, open, clickable]);

  const alignedBody = (
    <>
      {railTone && (
        <span
          aria-hidden
          className={cn(
            'absolute inset-y-1.5 left-0 w-[2.5px] rounded-r-full',
            RAIL_TONE[railTone],
          )}
        />
      )}

      <span className="col-start-1 row-start-1 flex min-w-0 flex-col">
        <span
          className={cn(
            'truncate type-small',
            quiet ? 'text-muted-ink' : 'font-medium text-ink',
          )}
        >
          {title}
        </span>
        {qualifier && (
          <span className="truncate font-mono text-[11px] text-muted-soft">
            {qualifier}
          </span>
        )}
      </span>

      <span className="col-span-2 flex min-w-0 flex-col gap-1 @[520px]:col-span-1 @[520px]:col-start-2 @[520px]:row-start-1">
        {sub && (
          <span
            ref={subRef}
            className={cn(
              'min-w-0 pt-px type-caption leading-[1.45]',
              quiet ? 'text-muted-soft' : 'text-muted-ink',
              !open && 'line-clamp-2',
            )}
          >
            {sub}
          </span>
        )}
        {tag && (
          <span className="flex flex-wrap items-center gap-1.5">{tag}</span>
        )}
      </span>

      <span className="col-start-2 row-start-1 flex shrink-0 items-center justify-end gap-2 pt-0.5 @[520px]:col-start-3">
        {(value || valueSub) && (
          <span className="flex shrink-0 flex-col items-end gap-px">
            {value && (
              <span
                className={cn(
                  'min-w-7 text-right type-caption tabular-nums',
                  valueTone
                    ? TONE_TEXT[valueTone]
                    : railTone === 'bad'
                      ? TONE_TEXT.bad
                      : 'text-muted-soft',
                )}
              >
                {value}
              </span>
            )}
            {valueSub && (
              <span
                className={cn(
                  'text-right type-caption tabular-nums',
                  valueTone ? TONE_TEXT[valueTone] : 'text-muted-soft',
                )}
              >
                {valueSub}
              </span>
            )}
          </span>
        )}
        {action ??
          (reserveAction && (
            <span
              aria-hidden
              className="hidden w-[58px] @[520px]:inline-block"
            />
          ))}
        {expandable && (
          <ChevronRightIcon
            size={14}
            className={cn(
              'shrink-0 self-center text-muted-ink transition-transform duration-(--duration-fast) group-hover:text-ink',
              open && 'rotate-90',
            )}
          />
        )}
      </span>
    </>
  );

  const stackedBody = (
    <>
      {lead}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <span
            className={cn(
              'min-w-0 type-small wrap-break-word',
              quiet ? 'text-muted-ink' : 'font-medium text-ink',
            )}
          >
            {title}
          </span>
          {qualifier && (
            <span className="min-w-0 truncate type-small text-muted-ink">
              {qualifier}
            </span>
          )}
          {tag}
        </span>
        {sub && (
          <span
            ref={subRef}
            className={cn(
              'min-w-0 type-caption text-muted-ink',
              !open && 'line-clamp-2',
            )}
          >
            {sub}
          </span>
        )}
      </span>
      {(value || valueSub || action || expandable) && (
        <span className="flex shrink-0 items-center gap-2.5 self-center">
          {(value || valueSub) && (
            <span className="flex shrink-0 flex-col items-end gap-px">
              {value && (
                <span
                  className={cn(
                    'type-small font-medium tabular-nums',
                    valueTone ? TONE_TEXT[valueTone] : 'text-ink',
                  )}
                >
                  {value}
                </span>
              )}
              {valueSub && (
                <span
                  className={cn(
                    'type-caption tabular-nums',
                    valueTone ? TONE_TEXT[valueTone] : 'text-muted-soft',
                  )}
                >
                  {valueSub}
                </span>
              )}
            </span>
          )}
          {action}
          {expandable && (
            <ChevronRightIcon
              size={14}
              className={cn(
                'shrink-0 self-center text-muted-soft transition-transform duration-(--duration-fast) group-hover:text-ink',
                open && 'rotate-90',
              )}
            />
          )}
        </span>
      )}
    </>
  );

  const body = aligned ? alignedBody : stackedBody;

  const cls = aligned
    ? cn(
        'group relative grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 px-4 text-left transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover @[520px]:grid-cols-[minmax(140px,200px)_minmax(0,1fr)_auto] @[520px]:gap-x-4 @[520px]:gap-y-0',
        quiet ? 'py-2' : 'py-2.5',
        clickable && 'cursor-pointer',
      )
    : cn(
        'group flex w-full gap-2.5 px-3.5 py-2.5 text-left',
        sub ? 'items-start' : 'items-center',
        clickable &&
          'cursor-pointer transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover',
      );

  const toggle = () => (expandable ? setOpen(!open) : onPress?.());

  return (
    <li className="[&+&]:border-t [&+&]:border-hairline-soft">
      {clickable && !action ? (
        <button
          type="button"
          aria-expanded={expandable ? open : undefined}
          onClick={toggle}
          className={cls}
        >
          {body}
        </button>
      ) : clickable ? (
        <div
          role="button"
          tabIndex={0}
          aria-expanded={expandable ? open : undefined}
          onClick={toggle}
          onKeyDown={e => {
            if (e.target !== e.currentTarget) return;

            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggle();
            }
          }}
          className={cls}
        >
          {body}
        </div>
      ) : (
        <div className={cls}>{body}</div>
      )}
      {open && hasChildren && (
        <div
          className={cn(
            'flex flex-col gap-3 pt-1 pb-3.5',
            aligned ? 'px-4' : lead ? 'pr-3.5 pl-[44px]' : 'px-3.5',
          )}
        >
          {children}
        </div>
      )}
    </li>
  );
}

/** The 20px round mark subagent rows lead with: an icon on a faint fill. */
export function Mark({icon: Icon, tone}: {icon: LucideIcon; tone?: Tone}) {
  return (
    <span
      className={cn(
        'mt-px inline-flex size-5 shrink-0 items-center justify-center rounded-full',
        tone === 'good'
          ? 'bg-success-soft text-success-ink ring-1 ring-inset ring-success-ink/20'
          : tone === 'warn'
            ? 'bg-warning-soft text-warning-ink ring-1 ring-inset ring-warning-ink/20'
            : tone === 'bad'
              ? 'bg-error-soft text-error-ink ring-1 ring-inset ring-error-ink/20'
              : 'bg-ink/10 text-ink',
      )}
    >
      <Icon size={11} />
    </span>
  );
}

const TILE: Record<string, string> = {
  red: 'bg-error-soft text-error-ink ring-1 ring-inset ring-error-ink/20',
  orange:
    'bg-warning-soft text-warning-ink ring-1 ring-inset ring-warning-ink/20',
  green:
    'bg-success-soft text-success-ink ring-1 ring-inset ring-success-ink/20',
  teal: 'bg-success-soft text-success-ink ring-1 ring-inset ring-success-ink/20',
  blue: 'bg-ink/[0.07] text-ink ring-1 ring-inset ring-hairline',
  purple: 'bg-ink/[0.07] text-ink ring-1 ring-inset ring-hairline',
  pink: 'bg-error-soft text-error-ink ring-1 ring-inset ring-error-ink/20',
  grey: 'bg-ink/[0.06] text-muted-ink ring-1 ring-inset ring-hairline-soft',
};

/** A leading square for things with an identity (an airline, a place, a service): letters or an icon. */
export function Tile({
  text,
  icon: Icon,
  color = 'grey',
}: {
  text?: string;
  icon?: LucideIcon;
  color?: string;
}) {
  const isRank = Boolean(text && /^\d{1,2}$/.test(text.trim()));

  return (
    <span
      className={cn(
        'mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] text-[11px] font-medium tabular-nums',
        isRank
          ? 'bg-ink/[0.05] text-muted-ink ring-1 ring-inset ring-hairline-soft'
          : (TILE[color] ?? TILE.grey),
      )}
    >
      {Icon ? <Icon size={12} /> : text}
    </span>
  );
}

/** The model chip from the subagent header, for tags like "Fastest", and as tabs. */
export function Chip({
  children,
  tone,
  active,
  onClick,
}: {
  children: ReactNode;
  tone?: Tone;
  active?: boolean;
  onClick?: () => void;
}) {
  const cls = cn(
    'inline-flex shrink-0 items-center gap-1 rounded-[5px] border px-1.5 whitespace-nowrap',
    tone
      ? 'h-[18px] text-[10.5px] font-medium'
      : 'h-5 type-caption font-normal',
    tone === 'good'
      ? 'border-transparent bg-success-soft text-success-ink'
      : tone === 'warn'
        ? 'border-transparent bg-warning-soft text-warning-ink'
        : tone === 'bad'
          ? 'border-transparent bg-error-soft text-error-ink'
          : active
            ? 'border-hairline bg-ink/10 text-ink'
            : 'border-hairline-soft bg-surface text-muted-ink',
    onClick &&
      'cursor-pointer transition-[background-color,color] duration-(--duration-fast) hover:text-ink',
  );

  return onClick ? (
    <button type="button" className={cls} onClick={onClick}>
      {children}
    </button>
  ) : (
    <span className={cls}>{children}</span>
  );
}

export function TabChips({
  tabs,
  value,
  onChange,
  className,
}: {
  tabs: {label: string; value?: string}[];
  value: number;
  onChange: (n: number) => void;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'inline-flex flex-wrap items-center rounded-[7px] border border-hairline-soft bg-surface p-0.5',
        className,
      )}
    >
      {tabs.map((t, n) => {
        const isActive = n === value;

        return (
          <button
            key={`${n}-${t.label}`}
            type="button"
            onClick={() => onChange(n)}
            className={cn(
              'inline-flex h-[22px] cursor-pointer items-center gap-1.5 rounded-[5px] px-2.5 text-[11.5px] whitespace-nowrap transition-[background-color,color] duration-(--duration-fast)',
              isActive
                ? 'bg-surface-card font-medium text-ink ring-1 ring-inset ring-hairline-soft'
                : 'font-normal text-muted-ink hover:text-ink',
            )}
          >
            {t.label}
            {t.value && (
              <span className="text-muted-soft tabular-nums">{t.value}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** Under the panel: where it came from on the left, the card's actions on the right. */
export function Footer({
  source,
  children,
}: {
  source?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="-mt-0.5 flex min-h-9 flex-wrap items-center gap-x-3 gap-y-1.5 px-4 pb-2 type-caption text-muted-soft">
      {source && <span className="min-w-0 truncate">{source}</span>}
      <span className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        {children}
      </span>
    </div>
  );
}

export function RowAct({
  children,
  external,
  plain,
  onClick,
}: {
  children: ReactNode;
  external?: boolean;
  /** Outlined, for a secondary action such as one on a closed row. */
  plain?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-[6px] border px-2 text-[11px] font-medium transition-all',
        plain
          ? 'border-hairline-strong bg-transparent text-muted-ink hover:text-ink'
          : 'border-primary bg-primary text-primary-foreground hover:bg-primary/85',
      )}
      onClick={e => {
        e.stopPropagation();
        onClick?.();
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.stopPropagation();
        }
      }}
    >
      {children}
      {external && <ArrowUpRightIcon size={11} />}
    </button>
  );
}

export function Act({
  children,
  primary,
  onClick,
}: {
  children: ReactNode;
  primary?: boolean;
  onClick?: () => void;
}) {
  return (
    <Button
      size="xs"
      variant={primary ? 'default' : 'ghost'}
      className={
        primary
          ? 'bg-ink text-canvas hover:bg-ink/85'
          : 'text-primary hover:bg-primary/12 hover:text-primary'
      }
      onClick={e => {
        e.stopPropagation();
        onClick?.();
      }}
    >
      {children}
    </Button>
  );
}

/** A low–high bar on a shared scale (temperatures, price ranges). */
export function Range({
  lo,
  hi,
  min,
  max,
}: {
  lo: number;
  hi: number;
  min: number;
  max: number;
}) {
  const span = max - min || 1;

  return (
    <span className="relative h-1 flex-1 rounded-full bg-ink/8">
      <span
        className="absolute inset-y-0 rounded-full bg-ink/55"
        style={{
          left: `${((lo - min) / span) * 100}%`,
          right: `${((max - hi) / span) * 100}%`,
        }}
      />
    </span>
  );
}

/** Steps along a bar: done ones in ink, the current one ringed, the rest faint. */
export function Steps({steps, at}: {steps: string[]; at: number}) {
  const now = Math.min(at, steps.length - 1);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative flex items-center justify-between">
        <span className="absolute inset-x-1 top-1/2 h-0.5 -translate-y-1/2 rounded-full bg-ink/8" />
        <span
          className="absolute top-1/2 left-1 h-0.5 -translate-y-1/2 rounded-full bg-ink/60"
          style={{width: `calc(${(now / (steps.length - 1)) * 100}% - 8px)`}}
        />
        {steps.map((s, n) => (
          <span
            key={`${n}-${s}`}
            className={cn(
              'relative size-2.5 rounded-full border-2',
              n < now
                ? 'border-ink/60 bg-ink/60'
                : n === now
                  ? 'border-ink bg-surface'
                  : 'border-hairline-strong bg-surface',
            )}
          />
        ))}
      </div>
      <div className="flex justify-between gap-2 type-caption">
        {steps.map((s, n) => (
          <span
            key={`${n}-${s}`}
            className={cn(
              'min-w-0 truncate',
              n === now ? 'text-ink' : 'text-muted-soft',
              n === 0
                ? 'text-left'
                : n === steps.length - 1
                  ? 'text-right'
                  : 'text-center',
            )}
          >
            {s}
          </span>
        ))}
      </div>
    </div>
  );
}
