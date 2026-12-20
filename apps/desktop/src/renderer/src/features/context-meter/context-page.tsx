import type {ThreadContext} from '@n8n-werk/protocol/host-api/types';
import {type ReactNode, useMemo, useState} from 'react';

import {SubscriptionCostHint} from '@/components/cost-tag';
import {UserMessageText} from '@/features/transcript';
import {subscriptionCostNote, usdCents} from '@/lib/cost';
import {cn} from '@/lib/utils';

import {compact, percent} from './context-model';
import {PromptItems} from './prompt-items';
import {
  analyseTurn,
  CACHE,
  SEGMENTS,
  type SegmentKey,
  type StepInfo,
  type TurnInfo,
} from './turn-model';
import {type Turn, turnsOf} from './use-thread-context';

/** What filled the model's context window for the selected message: one chart of its calls, then the picked call's prompt and output. */
export function ContextPage({
  context,
  error,
  turn,
  usageIndex,
}: {
  context: ThreadContext | null;
  error: string | null;
  turn: Turn | undefined;
  /** Index of the selected turn in `context.usage`. */
  usageIndex: number;
}) {
  const info = useMemo(() => {
    if (!context || !turn) return null;
    const turns = turnsOf(context.messages);
    const next = turns[turns.findIndex(t => t.user === turn.user) + 1];

    return analyseTurn(
      context,
      turn,
      context.usage[usageIndex] ?? [],
      next?.user ?? context.messages.length,
    );
  }, [context, turn, usageIndex]);

  return (
    <div className="mx-auto flex max-w-(--content-width) flex-col gap-5 px-6 pt-6 pb-10">
      {error ? (
        <p className="type-small text-error-ink">{error}</p>
      ) : !context ? (
        <p className="type-small text-muted-ink">Loading…</p>
      ) : !info ? (
        <p className="type-small text-muted-ink">No messages yet.</p>
      ) : (
        // Keyed by message, so switching messages starts on its last call with nothing filtered.
        <TurnView key={info.user} info={info} context={context} />
      )}
    </div>
  );
}

const sumOf = (r: Record<string, number>) =>
  Object.values(r).reduce((a, b) => a + b, 0);

const callName = (s: StepInfo) => s.calls.join(', ') || 'reply';

/** Plain-language subscription note for `steps`, or null when none ran on a plan. */
function stepsPlanNote(steps: readonly StepInfo[]): string | null {
  let total = 0;
  let plan = 0;

  for (const s of steps) {
    if (!s.cost) continue;
    total += s.cost.total;
    if (s.plan) plan += s.cost.total;
  }

  return subscriptionCostNote(total, plan);
}

/** The turn as one of its calls saw it: that call's parts, cache and prompt. */
function scopeTo(info: TurnInfo, s: StepInfo): TurnInfo {
  return {
    ...info,
    sizes: s.parts,
    cache: s.cache,
    total: Math.max(sumOf(s.parts), 1),
    end: s.end,
    replaced: s.replaced,
    observations: s.observations,
    scale: s.scale,
  };
}

function TurnView({info, context}: {info: TurnInfo; context: ThreadContext}) {
  const [picked, setPicked] = useState(info.steps.length - 1);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<SegmentKey | null>(null);
  const step = info.steps[picked];
  const scoped = useMemo(() => step && scopeTo(info, step), [info, step]);

  return (
    <>
      {/* The message this is about, as it reads in the thread. */}
      <div className="my-2 flex max-w-[80%] flex-col items-end self-end">
        <UserMessageText text={info.text || '(empty message)'} />
      </div>

      {!step || !scoped ? (
        <p className="px-1.5 type-small text-muted-soft">
          The agent hasn't answered this message yet.
        </p>
      ) : (
        <>
          <CallChart
            info={info}
            picked={picked}
            hover={hover}
            focus={focus}
            onHover={setHover}
            onPick={setPicked}
            onFocus={k => setFocus(focus === k ? null : k)}
          />

          <Section
            title={`Sent to call ${step.n}`}
            aside={`${compact(step.input)} tokens`}
          >
            <PromptItems
              key={`sent:${picked}`}
              info={scoped}
              context={context}
              focus={focus}
            />
          </Section>
          <Section title={`Call ${step.n} returned`}>
            <PromptItems
              key={`did:${picked}`}
              info={scoped}
              context={context}
              focus={null}
              step={step}
            />
          </Section>

          <p className="flex flex-wrap items-center gap-x-1 border-hairline border-t pt-3 type-caption text-muted-soft tabular-nums">
            <span>
              Whole message: {info.steps.length}{' '}
              {info.steps.length === 1 ? 'call' : 'calls'} ·{' '}
              {compact(info.read)} read from cache · {compact(info.written)}{' '}
              written · {compact(info.outTokens)} out
              {info.steps.some(s => s.cost) ? ` · ${usdCents(info.cost)}` : ''}
            </span>
            {(() => {
              const note = stepsPlanNote(info.steps);

              return note ? (
                <SubscriptionCostHint note={note} size={12} />
              ) : null;
            })()}
          </p>
        </>
      )}
    </>
  );
}

function Section({
  title,
  aside,
  children,
}: {
  title: string;
  aside?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-1">
      <div className="flex items-baseline justify-between px-1.5 pb-1">
        <h3 className="type-caption font-medium text-muted-ink">{title}</h3>
        {aside && (
          <span className="type-caption text-muted-soft tabular-nums">
            {aside}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

function Dot({color}: {color: string}) {
  return (
    <span
      className={cn('inline-block size-1.5 shrink-0 rounded-full', color)}
    />
  );
}

const [READ, WRITTEN] = CACHE;

/**
 * Each call's prompt as a stacked bar, which is also how a call is picked; the shown call's numbers sit above it and its
 * parts below, each a filter for the lists. Hovering previews a call without picking it.
 */
function CallChart({
  info,
  picked,
  hover,
  focus,
  onHover,
  onPick,
  onFocus,
}: {
  info: TurnInfo;
  picked: number;
  hover: number | null;
  focus: SegmentKey | null;
  onHover: (index: number | null) => void;
  onPick: (index: number) => void;
  onFocus: (key: SegmentKey) => void;
}) {
  const {steps} = info;
  const shownIndex = hover ?? picked;
  const shown = steps[shownIndex]!;
  const shownTotal = Math.max(sumOf(shown.parts), 1);
  const peak = Math.max(...steps.map(s => s.input), 1);
  // Observations only get a place when the turn ran on them.
  const segments = SEGMENTS.filter(
    s => s.key !== 'memory' || steps.some(x => x.parts.memory > 0),
  );

  const dim = (i: number) => shownIndex !== i && 'opacity-35';

  return (
    <>
      <div className="flex items-end justify-between gap-4 pt-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="type-caption text-muted-soft">
            Call {shown.n} of {steps.length}
          </span>
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="text-[28px] leading-none font-semibold text-ink tabular-nums">
              {compact(shown.input)}
            </span>
            <span className="truncate font-mono text-[12px] text-muted-ink">
              {callName(shown)}
            </span>
          </span>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 type-small text-muted-ink tabular-nums">
          <span>
            {percent(shown.cache.read, Math.max(shown.input, 1))} cached
            {shown.cost ? ` · ${usdCents(shown.cost.total)}` : ''}
          </span>
          {(() => {
            const note = stepsPlanNote([shown]);

            return note ? <SubscriptionCostHint note={note} size={12} /> : null;
          })()}
        </span>
      </div>

      <div className="flex flex-col gap-1.5">
        <div
          className="flex h-32 items-end gap-1"
          onMouseLeave={() => onHover(null)}
        >
          {steps.map((s, i) => (
            <button
              type="button"
              key={s.n}
              aria-label={`Call ${s.n}: ${callName(s)}`}
              aria-pressed={picked === i}
              onMouseEnter={() => onHover(i)}
              onFocus={() => onHover(i)}
              onBlur={() => onHover(null)}
              onClick={() => onPick(i)}
              className={cn(
                'flex h-full min-w-0 flex-1 cursor-pointer flex-col justify-end border-0 bg-transparent p-0 transition-opacity duration-(--duration-fast) ease-(--ease-out)',
                dim(i),
              )}
            >
              <span
                className="flex w-full origin-bottom animate-[bar-grow_520ms_var(--ease-out)_both] flex-col-reverse gap-px overflow-hidden rounded-t-[3px]"
                style={{
                  height: `${(s.input / peak) * 100}%`,
                  animationDelay: `${Math.min(i, 30) * 12}ms`,
                }}
              >
                {segments.map(x => (
                  <span
                    key={x.key}
                    className={cn(
                      'w-full shrink-0 transition-opacity duration-(--duration-fast) ease-(--ease-out)',
                      x.color,
                      focus && focus !== x.key && 'opacity-20',
                    )}
                    style={{
                      height: `${(s.parts[x.key] / Math.max(s.input, 1)) * 100}%`,
                    }}
                  />
                ))}
              </span>
            </button>
          ))}
        </div>
        {/* Under each bar, how much of that call came from the cache and how much it wrote to it. */}
        <div className="flex gap-1">
          {steps.map((s, i) => (
            <span
              key={s.n}
              className={cn(
                'flex h-[3px] flex-1 overflow-hidden rounded-full bg-hairline transition-opacity duration-(--duration-fast) ease-(--ease-out)',
                dim(i),
              )}
            >
              <span
                className={READ.color}
                style={{
                  width: `${(s.cache.read / Math.max(s.input, 1)) * 100}%`,
                }}
              />
              <span
                className={WRITTEN.color}
                style={{
                  width: `${(s.cache.written / Math.max(s.input, 1)) * 100}%`,
                }}
              />
            </span>
          ))}
        </div>
        <div className="flex justify-between type-caption text-muted-soft">
          <span>Call 1</span>
          <span className="inline-flex items-center gap-1.5">
            <Dot color={READ.color} /> {READ.label.toLowerCase()}
            <span className="w-1.5" />
            <Dot color={WRITTEN.color} /> {WRITTEN.label.toLowerCase()}
          </span>
          <span>Call {steps.length}</span>
        </div>
      </div>

      <div
        className="-mx-1.5 grid gap-1 max-md:grid-cols-2!"
        style={{
          gridTemplateColumns: `repeat(${segments.length}, minmax(0, 1fr))`,
        }}
      >
        {segments.map(s => (
          <button
            key={s.key}
            type="button"
            aria-pressed={focus === s.key}
            onClick={() => onFocus(s.key)}
            className={cn(
              'flex min-w-0 cursor-pointer flex-col items-start gap-0.5 rounded-(--radius-sm) px-1.5 py-1.5 text-left transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover',
              focus === s.key && 'bg-selected',
            )}
          >
            <span className="inline-flex items-center gap-1.5 type-caption text-muted-ink">
              <Dot color={s.color} /> {s.label}
            </span>
            <span className="font-mono text-[13px] text-ink tabular-nums">
              {compact(shown.parts[s.key])}
              <span className="ml-1.5 text-[11.5px] text-muted-soft">
                {percent(shown.parts[s.key], shownTotal)}
              </span>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}
