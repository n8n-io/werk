// The view parts that hold state or draw: tabs, picks, form fields and the small chart. view-registry.tsx maps catalog
// elements onto these.
import {CheckIcon} from 'lucide-react';
import {Children, type ReactNode, useContext, useState} from 'react';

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
  const max = Math.max(...values);
  const min = type === 'bar' ? Math.min(0, ...values) : Math.min(...values);
  const span = max - min || 1;
  const ink = chartInk(good);

  if (type === 'bar')
    return (
      <div className="flex flex-col gap-1">
        <div className="flex h-14 items-end gap-1">
          {values.map((v, n) => (
            <span
              key={n}
              className="flex h-full flex-1 items-end justify-center"
            >
              <span
                title={`${labels?.[n] ?? n + 1}: ${v}`}
                className={cn(
                  'w-full max-w-7 rounded-[3px]',
                  good === undefined ? 'bg-ink/25' : 'bg-current',
                  ink,
                )}
                style={{height: `${Math.max(4, ((v - min) / span) * 100)}%`}}
              />
            </span>
          ))}
        </div>
        {labels && (
          <div className="flex gap-1 type-caption text-muted-soft">
            {values.map((_, n) => (
              <span key={n} className="flex-1 truncate text-center">
                {labels[n]}
              </span>
            ))}
          </div>
        )}
      </div>
    );

  const path = values
    .map(
      (v, n) =>
        `${n ? 'L' : 'M'}${(n / (values.length - 1)) * 100},${36 - ((v - min) / span) * 32}`,
    )
    .join(' ');

  return (
    <svg
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      className={cn('h-16 w-full', ink)}
      role="img"
    >
      <path d={`${path} L100,40 L0,40 Z`} className="fill-current opacity-10" />
      <path
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
