import {defineRegistry} from '@json-render/react';
import {type ViewSpec, viewCatalog} from '@n8n-werk/protocol/host-api/views';
import {Children, useContext} from 'react';

import {cn} from '@/lib/utils';

import {Chart, Choice, Form, ROWS_CLS, Tabs} from './view-controls';
import {
  Act,
  Chip,
  Group,
  Inline,
  Mark,
  Range,
  Row,
  RowAct,
  Steps,
  Tile,
} from './view-kit';
import {
  RowsLayoutContext,
  TONE_TEXT,
  type Tone,
  ViewSpecContext,
  iconOf,
} from './view-shared';

function isOpenAction(
  spec: ViewSpec | null,
  title: string,
  button: string,
): boolean {
  if (!spec) return /^open\b/i.test(button);
  const match = Object.values(spec.elements).find(
    el =>
      el.type === 'Row' &&
      el.props.title === title &&
      el.props.button === button,
  );

  const press = match?.on?.press;
  const list = Array.isArray(press) ? press : press ? [press] : [];

  return list.some(b => b.action === 'open');
}

const toneText = (good?: boolean) =>
  good === undefined
    ? 'text-muted-soft'
    : good
      ? TONE_TEXT.good
      : TONE_TEXT.bad;

/** How each catalog component is drawn, from the subagent card's parts in view-kit.tsx. */
export const {registry: viewRegistry} = defineRegistry(viewCatalog, {
  components: {
    Stack: ({props, children}) => (
      <div
        className={cn(
          'flex min-w-0',
          props.direction === 'horizontal'
            ? 'flex-row flex-wrap items-center gap-2'
            : 'flex-col gap-3',
        )}
      >
        {children}
      </div>
    ),

    Tabs: ({props, children}) => (
      <Tabs tabs={props.tabs} selected={props.selected}>
        {children}
      </Tabs>
    ),

    Rows: ({children}) => (
      <ul className="[&>*+*]:border-t [&>*+*]:border-hairline-soft">
        {children}
      </ul>
    ),

    Group: ({props}) => <Group label={props.label} count={props.count} />,

    Row: ({props, children, emit, on}) => {
      const {aligned, hasButton} = useContext(RowsLayoutContext);
      const spec = useContext(ViewSpecContext);
      const press = on('press').bound;
      const mark = props.mark && iconOf(props.mark.icon);
      const railTone = (props.mark?.tone ??
        props.tag?.tone ??
        props.valueTone) as Tone | undefined;

      const lead = props.tile ? (
        <Tile
          text={props.tile.text}
          icon={iconOf(props.tile.icon)}
          color={props.tile.color}
        />
      ) : !aligned && mark ? (
        <Mark icon={mark} tone={props.mark?.tone} />
      ) : undefined;

      const hasDetails = Children.count(children) > 0;
      const external =
        Boolean(props.button) &&
        press &&
        isOpenAction(spec, props.title, props.button!);

      return (
        <Row
          lead={lead}
          railTone={railTone}
          aligned={aligned}
          reserveAction={aligned && hasButton}
          title={<Inline text={props.title} />}
          qualifier={props.qualifier && <Inline text={props.qualifier} />}
          tag={
            props.tag && <Chip tone={props.tag.tone}>{props.tag.label}</Chip>
          }
          sub={props.sub && <Inline text={props.sub} />}
          value={props.value && <Inline text={props.value} />}
          valueSub={props.valueSub && <Inline text={props.valueSub} />}
          valueTone={props.valueTone as Tone | undefined}
          quiet={props.quiet}
          open={props.open}
          action={
            props.button && press ? (
              <RowAct
                external={external}
                plain={props.quiet}
                onClick={() => emit('press')}
              >
                {props.button}
              </RowAct>
            ) : undefined
          }
          onPress={!props.button && press ? () => emit('press') : undefined}
        >
          {hasDetails ? children : undefined}
        </Row>
      );
    },

    Section: ({props, children}) => (
      <div className="flex flex-col gap-1.5 border-t border-hairline-soft/70 pt-2.5 first:border-t-0 first:pt-1">
        <span className="text-[11px] font-medium tracking-[0.02em] text-muted-ink">
          {props.label}
        </span>
        {children}
      </div>
    ),

    Text: ({props}) => (
      <div className="flex flex-col gap-1">
        {props.label && (
          <span className="text-[11px] font-medium tracking-[0.02em] text-muted-ink">
            {props.label}
          </span>
        )}
        <p
          className={cn(
            'm-0 leading-relaxed wrap-break-word',
            props.tone === 'muted'
              ? 'type-caption text-muted-ink'
              : props.tone === 'strong'
                ? 'type-small font-medium text-ink'
                : 'type-small text-body-strong',
          )}
        >
          <Inline text={props.text} />
        </p>
      </div>
    ),

    Headline: ({props}) => (
      <div className="flex items-end gap-3">
        <span className="text-[28px] leading-none font-light text-ink tabular-nums">
          {props.value}
        </span>
        <span className="flex min-w-0 flex-col gap-px pb-0.5">
          {(props.title || props.change) && (
            <span className="flex items-baseline gap-2 type-small">
              {props.title && (
                <span className="font-medium text-ink">{props.title}</span>
              )}
              {props.change && (
                <span className={cn('tabular-nums', toneText(props.good))}>
                  {props.change}
                </span>
              )}
            </span>
          )}
          {props.detail && (
            <span className="truncate type-caption text-muted-soft">
              <Inline text={props.detail} />
            </span>
          )}
        </span>
      </div>
    ),

    Stats: ({props}) => (
      <div
        className="grid divide-x divide-hairline-soft"
        style={{
          gridTemplateColumns: `repeat(${props.items.length}, minmax(0, 1fr))`,
        }}
      >
        {props.items.map((s, n) => (
          <span
            key={`${n}-${s.label}`}
            className="flex min-w-0 flex-col gap-1 px-3.5 first:pl-0 last:pr-0"
          >
            <span className="truncate text-[11px] font-medium text-muted-soft">
              {s.label}
            </span>
            <span className="truncate text-[18px] leading-tight font-medium tracking-[-0.02em] text-ink tabular-nums">
              {s.value}
            </span>
            {s.change && (
              <span
                className={cn(
                  'truncate text-[11.5px] tabular-nums',
                  toneText(s.good),
                  s.good !== undefined && 'opacity-85',
                )}
              >
                {s.change}
              </span>
            )}
          </span>
        ))}
      </div>
    ),

    Fields: ({props}) =>
      props.split ? (
        <dl className="m-0 flex flex-col gap-1.5 type-caption leading-relaxed">
          {props.items.map((f, n) => (
            <div
              key={`${n}-${f.label}`}
              className="flex items-baseline justify-between gap-4"
            >
              <dt className="min-w-0 shrink-0 text-muted-soft">{f.label}</dt>
              <dd
                className={cn(
                  'm-0 min-w-0 text-right wrap-break-word',
                  f.strong ? 'font-medium text-ink' : 'text-body-strong',
                )}
              >
                <Inline text={f.value} />
              </dd>
            </div>
          ))}
        </dl>
      ) : (
        <dl className="m-0 grid grid-cols-[minmax(4.5rem,max-content)_1fr] gap-x-4 gap-y-2 type-caption leading-relaxed">
          {props.items.map((f, n) => (
            <div key={`${n}-${f.label}`} className="contents">
              <dt className="max-w-[11rem] text-muted-soft wrap-break-word">
                {f.label}
              </dt>
              <dd
                className={cn(
                  'm-0 min-w-0 wrap-break-word',
                  f.strong ? 'font-medium text-ink' : 'text-body-strong',
                )}
              >
                <Inline text={f.value} />
              </dd>
            </div>
          ))}
        </dl>
      ),

    Route: ({props}) => (
      <ol className="m-0 flex list-none flex-col gap-1 p-0 type-caption">
        {props.stops.flatMap((s, n) => [
          <li key={`s${n}`} className="flex min-w-0 gap-3">
            <span className="w-[4.75rem] shrink-0 whitespace-nowrap text-ink tabular-nums">
              <Inline text={s.time ?? ''} />
            </span>
            {s.code && (
              <span className="shrink-0 font-medium text-ink">{s.code}</span>
            )}
            <span className="min-w-0 truncate text-muted-ink">{s.place}</span>
          </li>,
          ...(s.leg && n < props.stops.length - 1
            ? [
                <li key={`l${n}`} className="flex gap-3 text-muted-soft">
                  <span className="w-[4.75rem] shrink-0 text-center">│</span>
                  {s.leg}
                </li>,
              ]
            : []),
        ])}
      </ol>
    ),

    Days: ({props}) => {
      const min = Math.min(...props.items.map(d => d.low));
      const max = Math.max(...props.items.map(d => d.high));
      const unit = props.unit ?? '';
      const hasNotes = props.items.some(d => Boolean(d.note));

      return (
        <ul className={ROWS_CLS}>
          {props.items.map((d, n) => {
            const Icon = iconOf(d.icon);

            return (
              <li
                key={`${n}-${d.label}`}
                className="flex items-center gap-3 px-3.5 py-2 type-small"
              >
                <span className="min-w-11 max-w-20 shrink-0 truncate font-medium text-ink">
                  {d.label}
                </span>
                {Icon && <Icon size={14} className="shrink-0 text-muted-ink" />}
                {hasNotes && (
                  <span className="w-24 shrink-0 truncate type-caption text-muted-ink">
                    {d.note}
                  </span>
                )}
                <span className="min-w-8 shrink-0 text-right whitespace-nowrap text-muted-soft tabular-nums">
                  {d.low}
                  {unit}
                </span>
                <Range lo={d.low} hi={d.high} min={min} max={max} />
                <span className="min-w-8 shrink-0 whitespace-nowrap text-ink tabular-nums">
                  {d.high}
                  {unit}
                </span>
              </li>
            );
          })}
        </ul>
      );
    },

    Events: ({props}) => (
      <ul className={ROWS_CLS}>
        {props.items.map((e, n) => (
          <li
            key={`${n}-${e.time}`}
            className="flex items-baseline gap-3 px-3.5 py-2 type-caption leading-relaxed"
          >
            <span className="min-w-16 shrink-0 whitespace-nowrap text-muted-soft tabular-nums">
              {e.time}
            </span>
            <span
              className={cn(
                'min-w-0 flex-1 wrap-break-word',
                n === 0 ? 'font-medium text-ink' : 'text-body-strong',
              )}
            >
              <Inline text={e.title} />
            </span>
            {e.detail && (
              <span className="ml-auto max-w-[35%] shrink-0 truncate text-muted-soft">
                {e.detail}
              </span>
            )}
          </li>
        ))}
      </ul>
    ),

    Schedule: ({props}) => (
      <ul className={ROWS_CLS}>
        {props.items.map((e, n) => (
          <li
            key={`${n}-${e.start}`}
            className="flex items-stretch gap-3 px-3.5 py-2"
          >
            <span className="flex min-w-11 shrink-0 flex-col whitespace-nowrap type-caption tabular-nums">
              <span className="text-ink">{e.start}</span>
              {e.end && <span className="text-muted-soft">{e.end}</span>}
            </span>
            <span
              className={cn(
                'my-0.5 min-h-6 w-0.5 shrink-0 self-stretch rounded-full',
                e.quiet ? 'bg-hairline-strong' : 'bg-ink/60',
              )}
            />
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span
                className={cn(
                  'min-w-0 type-small wrap-break-word',
                  e.quiet ? 'text-muted-ink' : 'font-medium text-ink',
                )}
              >
                <Inline text={e.title} />
              </span>
              {e.detail && (
                <span className="min-w-0 truncate type-caption text-muted-soft">
                  <Inline text={e.detail} />
                </span>
              )}
            </span>
          </li>
        ))}
      </ul>
    ),

    Steps: ({props}) => <Steps steps={props.steps} at={props.at} />,

    Compare: ({props}) => (
      <div
        className="grid type-small"
        style={{
          gridTemplateColumns: `minmax(5.5rem, max-content) repeat(${props.columns.length}, minmax(0, 1fr))`,
        }}
      >
        <span />
        {props.columns.map((c, n) => (
          <span
            key={`${n}-${c}`}
            className="min-w-0 truncate px-3 py-2 type-caption font-medium text-muted-soft"
          >
            {c}
          </span>
        ))}
        {props.rows.map((r, rn) => (
          <div key={`${rn}-${r.label}`} className="contents">
            <span className="max-w-[9.5rem] border-t border-hairline-soft px-3 py-2 type-caption text-muted-soft wrap-break-word">
              {r.label}
            </span>
            {props.columns.map((_, n) => (
              <span
                key={n}
                className={cn(
                  'min-w-0 border-t border-hairline-soft px-3 py-2 leading-snug wrap-break-word tabular-nums',
                  r.best === n ? 'font-medium text-ink' : 'text-muted-ink',
                )}
              >
                <Inline text={r.values[n] ?? ''} />
              </span>
            ))}
          </div>
        ))}
      </div>
    ),

    Chart: ({props}) => <Chart {...props} />,

    Progress: ({props}) => {
      const pct = Math.max(
        0,
        Math.min(100, (props.value / (props.max ?? 100)) * 100),
      );

      return (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-baseline justify-between gap-3 type-caption">
            <span className="text-body-strong">{props.label}</span>
            <span className="text-muted-soft tabular-nums">
              {props.detail ?? `${Math.round(pct)}%`}
            </span>
          </div>
          <span className="relative h-1 rounded-full bg-ink/8">
            <span
              className="absolute inset-y-0 left-0 rounded-full bg-ink/60"
              style={{width: `${pct}%`}}
            />
          </span>
        </div>
      );
    },

    Choice: ({props}) => <Choice {...props} />,

    Form: ({props}) => <Form fields={props.fields} layout={props.layout} />,

    Button: ({props, emit}) => (
      <Act primary={props.primary} onClick={() => emit('press')}>
        {props.label}
      </Act>
    ),
  },
  // Handled by the card, which knows the thread; see view-card.tsx.
  actions: {
    reply: async () => {},
    open: async () => {},
    rpc: async () => {},
  },
});
