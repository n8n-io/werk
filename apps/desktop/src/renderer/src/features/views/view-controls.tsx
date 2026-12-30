// The view parts that hold state or draw: tabs, picks, form fields and the small chart. view-registry.tsx maps catalog
// elements onto these.
import {CheckIcon} from 'lucide-react';
import {Children, type ReactNode, useContext, useId, useState} from 'react';

import {cn} from '@/lib/utils';

import {Inline, TabChips} from './view-kit';
import {ViewValuesContext} from './view-shared';

export const ROWS_CLS = '[&>li+li]:border-t [&>li+li]:border-hairline-soft';

export function Tabs({
  tabs,
  selected,
  children,
}: {
  tabs: {label: string; value?: string}[];
  selected?: number;
  children?: ReactNode;
}) {
  const [at, setAt] = useState(selected ?? 0);
  const panes = Children.toArray(children);

  return (
    <div className="flex flex-col gap-2.5">
      <TabChips tabs={tabs} value={at} onChange={setAt} />
      {panes[at] ?? panes[0]}
    </div>
  );
}

export function Choice({
  name,
  multiple,
  options,
  picked: start,
}: {
  name: string;
  multiple?: boolean;
  options: {label: string; detail?: string; value?: string}[];
  picked?: string[];
}) {
  const values = useContext(ViewValuesContext);
  const [picked, setPicked] = useState<string[]>(() => {
    const first = start ?? [];
    values.set(name, multiple ? first : (first[0] ?? ''));

    return first;
  });

  const pick = (v: string) => {
    let next = [v];
    if (multiple)
      next = picked.includes(v) ? picked.filter(p => p !== v) : [...picked, v];
    setPicked(next);
    values.set(name, multiple ? next : v);
  };

  return (
    <ul className={ROWS_CLS} role={multiple ? 'group' : 'radiogroup'}>
      {options.map(o => {
        const v = o.value ?? o.label;
        const on = picked.includes(v);

        return (
          <li key={v}>
            <button
              type="button"
              role={multiple ? 'checkbox' : 'radio'}
              aria-checked={on}
              onClick={() => pick(v)}
              className="flex w-full cursor-pointer items-start gap-2.5 px-3.5 py-2.5 text-left transition-[background-color] duration-(--duration-fast) hover:bg-floor-hover"
            >
              <span
                className={cn(
                  'mt-0.5 inline-flex size-4 shrink-0 items-center justify-center border',
                  multiple ? 'rounded-[5px]' : 'rounded-full',
                  on
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-hairline-strong',
                )}
              >
                {on &&
                  (multiple ? (
                    <CheckIcon size={11} strokeWidth={3} />
                  ) : (
                    <span className="size-1.5 rounded-full bg-canvas" />
                  ))}
              </span>
              <span className="flex min-w-0 flex-col gap-px">
                <span className="type-small font-medium text-ink">
                  <Inline text={o.label} />
                </span>
                {o.detail && (
                  <span className="type-caption text-muted-ink">
                    <Inline text={o.detail} />
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

interface FormField {
  name: string;
  label: string;
  value?: string;
  placeholder?: string;
  multiline?: boolean;
  half?: boolean;
}

export function Form({
  fields,
  layout,
}: {
  fields: FormField[];
  layout?: 'draft' | 'grid';
}) {
  const values = useContext(ViewValuesContext);
  useState(() => {
    for (const f of fields) values.set(f.name, f.value ?? '');

    return 0;
  });

  const bind = (f: FormField) => ({
    defaultValue: f.value,
    placeholder: f.placeholder,
    onChange: (e: {target: {value: string}}) =>
      values.set(f.name, e.target.value),
  });

  if (layout === 'grid')
    return (
      <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
        {fields.map(f => (
          <label
            key={f.name}
            className={cn('flex flex-col gap-1', !f.half && 'col-span-2')}
          >
            <span className="type-caption text-muted-soft">{f.label}</span>
            {f.multiline ? (
              <textarea
                dir="auto"
                rows={3}
                {...bind(f)}
                className="resize-none rounded-[8px] border border-hairline-soft bg-surface-card px-2 py-1.5 type-small text-ink outline-none placeholder:text-muted-soft focus:border-hairline-strong"
              />
            ) : (
              <input
                dir="auto"
                {...bind(f)}
                className="h-7 rounded-[8px] border border-hairline-soft bg-surface-card px-2 type-small text-ink outline-none placeholder:text-muted-soft focus:border-hairline-strong"
              />
            )}
          </label>
        ))}
      </div>
    );

  const lines = fields.filter(f => !f.multiline);
  const bodies = fields.filter(f => f.multiline);

  return (
    <div className="flex flex-col">
      {lines.length > 0 && (
        <div className="flex flex-col gap-1.5 px-3 py-2">
          {lines.map(f => (
            <label key={f.name} className="flex items-center gap-3 type-small">
              <span className="min-w-14 shrink-0 type-caption text-muted-soft">
                {f.label}
              </span>
              <input
                dir="auto"
                {...bind(f)}
                className="min-w-0 flex-1 bg-transparent text-ink outline-none placeholder:text-muted-soft"
              />
            </label>
          ))}
        </div>
      )}
      {bodies.map(f => (
        <div
          key={f.name}
          className="border-t border-hairline-soft px-3 py-2.5 first:border-t-0"
        >
          <textarea
            dir="auto"
            aria-label={f.label}
            rows={Math.min(
              10,
              Math.max(4, (f.value ?? '').split('\n').length + 1),
            )}
            {...bind(f)}
            className="w-full resize-none bg-transparent type-small leading-[1.6] text-body-strong outline-none placeholder:text-muted-soft"
          />
        </div>
      ))}
    </div>
  );
}

function chartInk(good?: boolean) {
  if (good === undefined) return 'text-muted-ink';

  return good ? 'text-diff-insert-ink' : 'text-diff-delete-ink';
}

function smoothMonotonePath(pts: Array<{x: number; y: number}>): string {
  if (pts.length === 0) return '';
  const p0 = pts[0]!;
  if (pts.length === 1) return `M${p0.x},${p0.y}`;
  const p1 = pts[1]!;
  if (pts.length === 2) return `M${p0.x},${p0.y} L${p1.x},${p1.y}`;

  const n = pts.length;
  const dx: number[] = [];
  const dy: number[] = [];
  const slope: number[] = [];

  for (let i = 0; i < n - 1; i++) {
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    const deltaX = next.x - curr.x;
    const deltaY = next.y - curr.y;
    dx.push(deltaX);
    dy.push(deltaY);
    slope.push(deltaX === 0 ? 0 : deltaY / deltaX);
  }

  const m: number[] = Array.from<number>({length: n}).fill(0);
  m[0] = slope[0] ?? 0;
  m[n - 1] = slope[n - 2] ?? 0;

  for (let i = 1; i < n - 1; i++) {
    const sPrev = slope[i - 1] ?? 0;
    const sCurr = slope[i] ?? 0;

    if (sPrev * sCurr <= 0) {
      m[i] = 0;
    } else {
      const dxPrev = dx[i - 1] ?? 0;
      const dxCurr = dx[i] ?? 0;
      const w1 = 2 * dxCurr + dxPrev;
      const w2 = dxCurr + 2 * dxPrev;
      m[i] = (w1 + w2) / (w1 / sPrev + w2 / sCurr);
    }
  }

  // Fritsch-Carlson monotonicity limiter so curves never overshoot adjacent data points.
  for (let i = 0; i < n - 1; i++) {
    const s = slope[i] ?? 0;

    if (s === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }

    const alpha = (m[i] ?? 0) / s;
    const beta = (m[i + 1] ?? 0) / s;
    const mag = Math.hypot(alpha, beta);

    if (mag > 3) {
      const tau = 3 / mag;
      m[i] = tau * alpha * s;
      m[i + 1] = tau * beta * s;
    }
  }

  const first = pts[0]!;
  let d = `M${first.x.toFixed(2)},${first.y.toFixed(2)}`;

  for (let i = 0; i < n - 1; i++) {
    const curr = pts[i]!;
    const next = pts[i + 1]!;
    const step = (dx[i] ?? 0) / 3;
    const c1x = curr.x + step;
    const c1y = curr.y + (m[i] ?? 0) * step;
    const c2x = next.x - step;
    const c2y = next.y - (m[i + 1] ?? 0) * step;
    d += ` C${c1x.toFixed(2)},${c1y.toFixed(2)} ${c2x.toFixed(2)},${c2y.toFixed(2)} ${next.x.toFixed(2)},${next.y.toFixed(2)}`;
  }

  return d;
}

export function Chart({
  type,
  values,
  labels,
  good,
}: {
  type: 'line' | 'bar';
  values: number[];
  labels?: string[];
  good?: boolean;
}) {
  const gradId = useId();
  const [hovered, setHovered] = useState<number | null>(null);
  const max = Math.max(...values);
  const min = type === 'bar' ? Math.min(0, ...values) : Math.min(...values);
  const span = max - min || 1;
  const ink = chartInk(good);

  if (type === 'bar')
    return (
      <div
        className="flex flex-col gap-1.5 pt-1"
        onMouseLeave={() => setHovered(null)}
      >
        <div className="relative flex h-20 items-end gap-1.5 pt-5">
          {/* Subtle horizontal reference lines */}
          <div className="pointer-events-none absolute inset-x-0 top-[calc(1.25rem+(100%-1.25rem)/3)] border-t border-hairline-soft/60" />
          <div className="pointer-events-none absolute inset-x-0 top-[calc(1.25rem+(100%-1.25rem)*2/3)] border-t border-hairline-soft/60" />
          {values.map((v, n) => {
            const isActive = hovered === n;
            const isDimmed = hovered !== null && !isActive;

            return (
              <span
                key={n}
                onMouseEnter={() => setHovered(n)}
                className="relative flex h-full flex-1 items-end justify-center"
              >
                {isActive && (
                  <span className="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-surface-strong px-1.5 py-0.5 font-mono text-[10px] leading-none text-ink">
                    {v}
                  </span>
                )}
                <span
                  title={`${labels?.[n] ?? n + 1}: ${v}`}
                  className={cn(
                    'w-full max-w-8 rounded-t-[4px] transition-opacity duration-150',
                    good === undefined ? 'bg-ink/25' : 'bg-current',
                    ink,
                    isActive
                      ? 'opacity-95'
                      : isDimmed
                        ? 'opacity-35'
                        : 'opacity-70',
                  )}
                  style={{height: `${Math.max(6, ((v - min) / span) * 100)}%`}}
                />
              </span>
            );
          })}
        </div>
        {labels && (
          <div className="flex gap-1.5 type-caption text-muted-soft">
            {values.map((_, n) => (
              <span
                key={n}
                className={cn(
                  'flex-1 truncate text-center transition-colors',
                  hovered === n && 'text-ink',
                )}
              >
                {labels[n]}
              </span>
            ))}
          </div>
        )}
      </div>
    );

  const W = 320;
  const H = 92;
  const padTop = 10;
  const padBottom = 8;
  const innerH = H - padTop - padBottom;
  const count = values.length;

  const pts = values.map((v, n) => ({
    x: count > 1 ? (n / (count - 1)) * W : W / 2,
    y: padTop + (1 - (v - min) / span) * innerH,
  }));

  const linePath = smoothMonotonePath(pts);
  const firstPt = pts[0];
  const lastPt = pts[pts.length - 1];
  const areaPath =
    firstPt && lastPt && pts.length > 1
      ? `${linePath} L${lastPt.x.toFixed(2)},${H} L${firstPt.x.toFixed(2)},${H} Z`
      : '';

  const activeIdx = hovered ?? count - 1;
  const activePt = pts[activeIdx];
  const activeVal = values[activeIdx];
  const activeLabel = labels?.[activeIdx];

  return (
    <div
      className="flex flex-col gap-1.5 pt-1"
      onMouseLeave={() => setHovered(null)}
    >
      <div className={cn('relative h-24 w-full', ink)}>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="h-full w-full overflow-visible"
          role="img"
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="currentColor" stopOpacity="0.22" />
              <stop offset="100%" stopColor="currentColor" stopOpacity="0" />
            </linearGradient>
          </defs>
          {/* Quiet horizontal gridlines */}
          {[0.25, 0.5, 0.75].map(frac => (
            <line
              key={frac}
              x1={0}
              x2={W}
              y1={padTop + frac * innerH}
              y2={padTop + frac * innerH}
              stroke="currentColor"
              strokeOpacity="0.08"
              strokeDasharray="2 3"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}
          <path
            d={linePath}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            strokeLinecap="round"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>

        {/* Active vertical guide + crisp unstretched dot */}
        {activePt && (
          <>
            {hovered !== null && (
              <div
                className="pointer-events-none absolute top-1 bottom-0 w-px bg-hairline"
                style={{left: `${(activePt.x / W) * 100}%`}}
              />
            )}
            <div
              className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current ring-2 ring-surface-card transition-all duration-100"
              style={{
                left: `${(activePt.x / W) * 100}%`,
                top: `${(activePt.y / H) * 100}%`,
              }}
            />
            {hovered !== null && (
              <div
                className="pointer-events-none absolute -top-1 -translate-x-1/2 rounded-md border border-hairline-soft bg-surface-card px-1.5 py-0.5 font-mono text-[10px] leading-none text-ink shadow-sm whitespace-nowrap"
                style={{
                  left: `${Math.min(90, Math.max(10, (activePt.x / W) * 100))}%`,
                }}
              >
                {activeLabel ? `${activeLabel} · ${activeVal}` : activeVal}
              </div>
            )}
          </>
        )}

        {/* Pointer overlay snapping to the nearest observation */}
        <div
          className="absolute inset-0 cursor-crosshair"
          onMouseMove={e => {
            if (count <= 1) {
              setHovered(0);

              return;
            }

            const rect = e.currentTarget.getBoundingClientRect();
            const rel =
              rect.width > 0 ? (e.clientX - rect.left) / rect.width : 0;

            const idx = Math.max(
              0,
              Math.min(count - 1, Math.round(rel * (count - 1))),
            );

            setHovered(idx);
          }}
        />
      </div>

      {labels && labels.length > 0 && (
        <div className="relative h-4 type-caption text-muted-soft">
          {labels.slice(0, count).map((lbl, n) => {
            const pct = count > 1 ? (n / (count - 1)) * 100 : 50;
            const align =
              count === 1
                ? '-translate-x-1/2'
                : n === 0
                  ? 'translate-x-0'
                  : n === count - 1
                    ? '-translate-x-full'
                    : '-translate-x-1/2';

            return (
              <span
                key={n}
                style={{left: `${pct}%`}}
                className={cn(
                  'absolute top-0 whitespace-nowrap transition-colors',
                  align,
                  hovered === n && 'font-medium text-ink',
                )}
              >
                {lbl}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
