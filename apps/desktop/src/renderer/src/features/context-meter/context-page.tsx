import type {
  ContextMessage,
  ThreadContext,
} from '@n8n-werk/protocol/host-api/types';
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  XIcon,
} from 'lucide-react';
import {useEffect, useMemo, useRef, useState} from 'react';

import {SubscriptionCostHint} from '@/components/cost-tag';
import {UserMessageText} from '@/features/transcript';
import type {Item as TranscriptItem} from '@/features/transcript/transcript-reducer';
import {subscriptionCostNote, usdCents} from '@/lib/cost';
import {telemetry} from '@/lib/telemetry';
import {cn} from '@/lib/utils';

import {
  compact,
  json,
  percent,
  replyText,
  tokens,
  typedText,
} from './context-model';
import {
  friendlyToolLabel,
  type PromptItemData,
  stripMarkdownInline,
  toolCallSubjectText,
  type ToolTranscriptItem,
  unwrapToolOutput,
} from './prompt-item-model';
import {PromptItemBody, PromptItemInlineMeta} from './prompt-items';
import {
  analyseTurn,
  CACHE,
  SEGMENTS,
  type SegmentKey,
  type StepInfo,
  type TurnInfo,
} from './turn-model';
import {type Turn, turnsOf} from './use-thread-context';

const PAGE = 12;
const [READ, WRITTEN] = CACHE;

const sumOf = (r: Record<string, number>) =>
  Object.values(r).reduce((a, b) => a + b, 0);

const callName = (s: StepInfo) => s.calls.join(', ') || 'reply';
const firstLine = (s: string) => s.trim().split('\n')[0] ?? '';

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

function niceCeiling(n: number): number {
  if (n <= 0) return 1000;
  const exp = 10 ** Math.floor(Math.log10(n));
  const step = [1, 2, 2.5, 5, 10].find(s => s * exp >= n) ?? 10;

  return step * exp;
}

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

interface Item extends PromptItemData {
  id: string;
  segment: SegmentKey;
  tokens: number;
}

const userBody = (m: ContextMessage) =>
  typeof m.content === 'string'
    ? m.content
    : m.content
        .map(p => (p.type === 'text' ? String(p.text ?? '') : `[${p.type}]`))
        .join('\n\n');

function leadOf(
  info: TurnInfo,
  context: ThreadContext,
): {index: number; message: ContextMessage} | null {
  if (!info.observations) return null;
  const lead = context.leads?.find(l => l.from === info.replaced);
  if (!lead) return null;
  const finished = context.messages
    .slice(info.replaced, info.end)
    .some(m => m.role === 'user');

  return {
    index: Math.min(info.replaced, info.user),
    message: finished ? lead.after : lead.during,
  };
}

function messageItems(
  context: ThreadContext,
  from: number,
  to: number,
  user: number,
  scale = 1,
  lead: {index: number; message: ContextMessage} | null = null,
  toolItems?: Record<string, ToolTranscriptItem>,
): Item[] {
  const items: Item[] = [];

  for (let i = from; i < to; i++) {
    const m = context.messages[i]!;
    const raw = typeof m.content === 'string' ? m.content : json(m.content);
    const segment: SegmentKey = i >= user ? 'fresh' : 'history';

    if (m.role === 'user') {
      const body = lead?.index === i ? userBody(lead.message) : userBody(m);
      items.push({
        id: `m:${i}`,
        kind: 'user',
        label: 'You',
        subject: stripMarkdownInline(firstLine(typedText(m))),
        monoSubject: false,
        segment,
        tokens: Math.round(tokens(body.length) * scale),
        raw: body,
      });

      continue;
    }

    if (m.role === 'assistant') {
      const parts = Array.isArray(m.content) ? m.content : [];
      const calls = parts.filter(p => p.type === 'tool-call');
      const text = replyText(m).trim();

      if (calls.length > 0) {
        const next = i + 1 < to ? context.messages[i + 1] : undefined;
        const hasResult = next?.role === 'tool';
        const nextRaw = hasResult
          ? typeof next.content === 'string'
            ? next.content
            : json(next.content)
          : '';

        const resultParts =
          hasResult && Array.isArray(next.content)
            ? next.content.filter(p => p.type === 'tool-result')
            : [];

        const firstCall = calls[0]!;
        const toolName = String(firstCall.toolName ?? 'tool');
        const callId =
          typeof firstCall.toolCallId === 'string'
            ? firstCall.toolCallId
            : `m:${i}`;

        const matchedResult =
          resultParts.find(r => r.toolCallId === firstCall.toolCallId) ??
          resultParts[0];

        const existingTranscript = toolItems?.[callId];
        const outputText = matchedResult
          ? unwrapToolOutput(matchedResult.output ?? matchedResult.result)
          : '';

        const synthToolItem: ToolTranscriptItem = existingTranscript ?? {
          kind: 'tool',
          id: callId,
          tool: toolName,
          input: firstCall.input,
          output: outputText,
          status: matchedResult?.isError ? 'error' : 'ok',
          summary: toolCallSubjectText(toolName, firstCall.input),
        };

        const combinedLen = raw.length + nextRaw.length;
        items.push({
          id: `m:${i}`,
          kind: 'tool-step',
          label: friendlyToolLabel(toolName),
          subject: toolCallSubjectText(toolName, firstCall.input),
          monoSubject: true,
          toolItem: synthToolItem,
          assistantText: text || undefined,
          segment,
          tokens: Math.round(tokens(combinedLen) * scale),
          raw: hasResult ? `${raw}\n\n${nextRaw}` : raw,
        });

        if (hasResult) i++;
        continue;
      }

      items.push({
        id: `m:${i}`,
        kind: 'assistant-reply',
        label: 'Replied',
        subject: stripMarkdownInline(firstLine(text)),
        monoSubject: false,
        segment,
        tokens: Math.round(tokens(raw.length) * scale),
        raw: text || raw,
      });

      continue;
    }

    const parts = Array.isArray(m.content) ? m.content : [];
    const first = parts[0] as
      | {toolName?: unknown; output?: unknown}
      | undefined;

    const toolName =
      typeof first?.toolName === 'string' ? first.toolName : 'tool';

    items.push({
      id: `m:${i}`,
      kind: 'tool-result-orphan',
      label: 'Result',
      subject: toolName,
      monoSubject: true,
      segment,
      tokens: Math.round(tokens(raw.length) * scale),
      raw: first ? unwrapToolOutput(first.output) : raw,
    });
  }

  return items;
}

function itemsOf(
  info: TurnInfo,
  context: ThreadContext,
  toolItems?: Record<string, ToolTranscriptItem>,
): Item[] {
  return [
    {
      id: 'system',
      kind: 'system',
      label: 'System',
      subject: stripMarkdownInline(firstLine(context.system)),
      monoSubject: false,
      segment: 'system',
      tokens: Math.round(tokens(context.system.length) * info.scale),
      raw: context.system,
    },
    ...context.tools.map(t => {
      const raw = json(t);
      const rec = t as {
        name: string;
        description?: string;
        parameters?: unknown;
        inputSchema?: unknown;
      };

      return {
        id: `tool:${t.name}`,
        kind: 'tool-def' as const,
        label: 'Tool',
        subject: t.name,
        monoSubject: true,
        toolName: t.name,
        segment: 'tools' as const,
        tokens: Math.round(tokens(raw.length) * info.scale),
        raw,
        toolDef: {
          name: rec.name,
          description: rec.description,
          parameters: rec.parameters ?? rec.inputSchema,
        },
      };
    }),
    ...(info.observations
      ? [
          {
            id: 'observations',
            kind: 'memory' as const,
            label: 'Observations',
            subject: stripMarkdownInline(firstLine(info.observations)),
            monoSubject: false,
            segment: 'memory' as const,
            tokens: info.sizes.memory,
            raw: info.observations,
          },
        ]
      : []),
    ...(info.replaced > info.user
      ? messageItems(
          context,
          info.user,
          info.user + 1,
          info.user,
          info.scale,
          leadOf(info, context),
          toolItems,
        )
      : []),
    ...messageItems(
      context,
      info.replaced,
      info.end,
      info.user,
      info.scale,
      leadOf(info, context),
      toolItems,
    ),
  ];
}

export function ContextPage({
  context,
  error,
  turn,
  usageIndex,
  transcriptItems,
}: {
  context: ThreadContext | null;
  error: string | null;
  turn: Turn | undefined;
  usageIndex: number;
  transcriptItems?: readonly TranscriptItem[];
}) {
  const viewedTracked = useRef(false);
  useEffect(() => {
    if (!context || viewedTracked.current) return;
    viewedTracked.current = true;
    telemetry.track('context_page_viewed', {
      turn_count: turnsOf(context.messages).length,
    });
  }, [context]);

  const toolItems = useMemo(() => {
    if (!transcriptItems?.length) return undefined;
    const map: Record<string, ToolTranscriptItem> = {};

    for (const item of transcriptItems) {
      if (item.kind === 'tool') map[item.id] = item;
    }

    return map;
  }, [transcriptItems]);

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

  if (error || !context || !info) {
    return (
      <div className="mx-auto flex w-full max-w-[920px] min-w-0 flex-col gap-6 px-6 pt-8 pb-12">
        <header className="flex flex-col gap-0.5">
          <h1 className="text-[18px] leading-tight font-semibold tracking-[-0.02em] text-ink">
            Context
          </h1>
        </header>
        {error ? (
          <p className="type-small text-error-ink">{error}</p>
        ) : !context ? (
          <p className="type-small text-muted-ink">Loading…</p>
        ) : (
          <p className="type-small text-muted-ink">No messages yet.</p>
        )}
      </div>
    );
  }

  return (
    <TurnView
      key={info.user}
      info={info}
      context={context}
      toolItems={toolItems}
    />
  );
}

function TurnView({
  info,
  context,
  toolItems,
}: {
  info: TurnInfo;
  context: ThreadContext;
  toolItems?: Record<string, ToolTranscriptItem>;
}) {
  const [picked, setPicked] = useState(info.steps.length - 1);
  const [hover, setHover] = useState<number | null>(null);
  const [focus, setFocus] = useState<SegmentKey | null>(null);
  const [showFullMessage, setShowFullMessage] = useState(false);

  const step = info.steps[picked];
  const shownIndex = hover ?? picked;
  const shown = info.steps[shownIndex] ?? step;
  const scoped = useMemo(() => step && scopeTo(info, step), [info, step]);

  const segments = useMemo(
    () =>
      SEGMENTS.filter(
        s => s.key !== 'memory' || info.steps.some(x => x.parts.memory > 0),
      ),
    [info.steps],
  );

  const shownTotal = shown ? Math.max(sumOf(shown.parts), 1) : 1;
  const peak = Math.max(...info.steps.map(s => s.input), 1);
  const ceiling = niceCeiling(peak);
  const barGap =
    info.steps.length > 24
      ? 'gap-[2px]'
      : info.steps.length > 10
        ? 'gap-1'
        : 'gap-1.5';

  const sentItems = useMemo(
    () => (scoped ? itemsOf(scoped, context, toolItems) : []),
    [scoped, context, toolItems],
  );

  const returnedItems = useMemo(
    () =>
      step
        ? messageItems(
            context,
            step.from,
            step.to,
            info.user,
            step.scale,
            null,
            toolItems,
          )
        : [],
    [context, step, info.user, toolItems],
  );

  const sentGroups = useMemo(
    () =>
      SEGMENTS.map(s => ({
        ...s,
        items: sentItems.filter(i => i.segment === s.key),
      })).filter(
        g =>
          (g.items.length > 0 || g.key === 'history') &&
          (!focus || g.key === focus),
      ),
    [sentItems, focus],
  );

  const focusedSegment = focus ? SEGMENTS.find(s => s.key === focus) : null;
  const wholePlanNote = stepsPlanNote(info.steps);
  const shownPlanNote = shown ? stepsPlanNote([shown]) : null;
  const messageTitle = firstLine(info.text) || '(empty message)';
  const isLongMessage =
    info.text.trim().length > 90 || info.text.includes('\n');

  const wholeCacheDenom = info.steps.reduce((a, s) => a + s.input, 0);
  const wholeCachePct =
    wholeCacheDenom > 0 ? percent(info.read, wholeCacheDenom) : '0%';

  return (
    <div className="h-full w-full overflow-y-auto">
      <div className="mx-auto flex w-full max-w-[920px] min-w-0 flex-col gap-6 px-6 pt-8 pb-12 max-md:px-3.5 max-md:pt-4">
        {/* Page Header — mirrors UsagePage single-column header + segmented control */}
        <header className="flex flex-col gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <h1 className="truncate text-[18px] leading-tight font-semibold tracking-[-0.02em] text-ink">
                  {messageTitle}
                </h1>
                {isLongMessage && (
                  <button
                    type="button"
                    onClick={() => setShowFullMessage(v => !v)}
                    className="shrink-0 cursor-pointer rounded-(--radius-xs) px-1.5 py-0.5 type-caption text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink"
                  >
                    {showFullMessage ? 'Hide' : 'Full prompt'}
                  </button>
                )}
              </div>
              <p className="flex flex-wrap items-center gap-x-1.5 type-caption text-muted-ink tabular-nums">
                <span>
                  {info.steps.length}{' '}
                  {info.steps.length === 1 ? 'model call' : 'model calls'}
                </span>
                <span className="text-muted-soft">·</span>
                <span>{compact(peak)} peak</span>
                <span className="text-muted-soft">·</span>
                <span>{wholeCachePct} cached</span>
                {info.steps.some(s => s.cost) && (
                  <>
                    <span className="text-muted-soft">·</span>
                    <span className="inline-flex items-center gap-1">
                      <span>{usdCents(info.cost)}</span>
                      {wholePlanNote && (
                        <SubscriptionCostHint note={wholePlanNote} size={11} />
                      )}
                    </span>
                  </>
                )}
              </p>
            </div>

            {/* Segmented call switcher — matches UsagePage's time-range switcher */}
            {info.steps.length > 1 &&
              (info.steps.length <= 6 ? (
                <fieldset
                  aria-label="Model call"
                  className="m-0 inline-flex shrink-0 items-center gap-0.5 rounded-(--radius-control) border border-hairline-soft bg-surface-card p-0.5"
                >
                  {info.steps.map((s, i) => {
                    const active = picked === i;

                    return (
                      <button
                        key={s.n}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setPicked(i)}
                        className={cn(
                          'inline-flex h-7 cursor-pointer items-center justify-center rounded-(--radius-xs) px-2.5 type-caption font-medium whitespace-nowrap tabular-nums transition-colors duration-(--duration-fast)',
                          active
                            ? 'bg-selected text-ink shadow-[0_1px_2px_rgb(0_0_0/8%)]'
                            : 'text-muted-ink hover:bg-floor-hover hover:text-ink',
                        )}
                      >
                        Call {s.n}
                      </button>
                    );
                  })}
                </fieldset>
              ) : (
                <div className="inline-flex shrink-0 items-center gap-0.5 rounded-(--radius-control) border border-hairline-soft bg-surface-card p-0.5">
                  <button
                    type="button"
                    disabled={picked <= 0}
                    onClick={() => setPicked(p => Math.max(0, p - 1))}
                    aria-label="Previous call"
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink disabled:cursor-default disabled:opacity-35"
                  >
                    <ChevronLeftIcon size={13} />
                  </button>
                  <span className="px-2 type-caption font-medium text-ink tabular-nums">
                    Call {picked + 1} / {info.steps.length}
                  </span>
                  <button
                    type="button"
                    disabled={picked >= info.steps.length - 1}
                    onClick={() =>
                      setPicked(p => Math.min(info.steps.length - 1, p + 1))
                    }
                    aria-label="Next call"
                    className="inline-flex size-7 cursor-pointer items-center justify-center rounded-(--radius-xs) text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink disabled:cursor-default disabled:opacity-35"
                  >
                    <ChevronRightIcon size={13} />
                  </button>
                </div>
              ))}
          </div>

          {showFullMessage && (
            <div className="rounded-(--radius-card) border border-hairline-soft bg-surface-card px-4 py-3">
              <UserMessageText text={info.text || '(empty message)'} />
            </div>
          )}
        </header>

        {!step || !scoped || !shown ? (
          <section className="rounded-(--radius-card) border border-hairline-soft bg-surface-card px-5 py-10 text-center">
            <p className="type-small text-muted-ink">
              The agent hasn't answered this message yet.
            </p>
          </section>
        ) : (
          <>
            {/* Hero Analytics Card — mirrors UsagePage's Spend Overview card */}
            <section
              aria-label="Context overview"
              className="overflow-hidden rounded-(--radius-card) border border-hairline bg-surface-card"
            >
              {/* Top 3-column KPI strip */}
              <div className="grid grid-cols-3 divide-x divide-hairline-soft border-b border-hairline-soft max-sm:grid-cols-1 max-sm:divide-x-0 max-sm:divide-y">
                <KpiCell
                  label="Prompt size"
                  value={compact(shown.input)}
                  sub={`Call ${shown.n} of ${info.steps.length} · ${callName(shown)}`}
                />
                <KpiCell
                  label="Cache hit"
                  value={percent(shown.cache.read, Math.max(shown.input, 1))}
                  sub={`${compact(shown.cache.read)} read · ${compact(shown.cache.written)} written`}
                />
                <KpiCell
                  label={shown.cost ? 'Call cost' : 'Output'}
                  info={shownPlanNote}
                  value={
                    shown.cost
                      ? usdCents(shown.cost.total)
                      : compact(info.outTokens)
                  }
                  sub={
                    shown.cost
                      ? `${usdCents(info.cost)} whole message · ${compact(info.outTokens)} out`
                      : `${info.steps.length} ${info.steps.length === 1 ? 'call' : 'calls'} total`
                  }
                />
              </div>

              {/* Chart canvas with subtle reference lines + stacked call bars + cache strip */}
              <div className="px-5 pt-4 pb-3.5">
                <div className="relative">
                  {/* Reference gridlines (ceiling, mid, 0) aligned exactly to bar bounds */}
                  <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0"
                  >
                    <div className="absolute inset-x-0 top-0 flex items-start gap-2">
                      <span className="h-px flex-1 border-t border-dashed border-hairline-soft/70" />
                      <span className="w-10 -translate-y-1.5 text-right type-caption leading-none text-muted-soft tabular-nums">
                        {compact(ceiling)}
                      </span>
                    </div>
                    <div className="absolute inset-x-0 top-1/2 flex -translate-y-1/2 items-center gap-2">
                      <span className="h-px flex-1 border-t border-dashed border-hairline-soft/50" />
                      <span className="w-10 text-right type-caption leading-none text-muted-soft tabular-nums">
                        {compact(Math.round(ceiling / 2))}
                      </span>
                    </div>
                    <div className="absolute inset-x-0 bottom-0 flex items-end gap-2">
                      <span className="h-px flex-1 bg-hairline-soft" />
                      <span className="w-10 translate-y-1 text-right type-caption leading-none text-muted-soft tabular-nums">
                        0
                      </span>
                    </div>
                  </div>

                  {/* Stacked call bars */}
                  <div
                    className={cn('relative flex h-36 items-end pr-12', barGap)}
                    onMouseLeave={() => setHover(null)}
                  >
                    {info.steps.map((s, i) => {
                      const active = shownIndex === i;

                      return (
                        <button
                          key={s.n}
                          type="button"
                          aria-label={`Call ${s.n}: ${callName(s)}`}
                          aria-pressed={picked === i}
                          onMouseEnter={() => setHover(i)}
                          onFocus={() => setHover(i)}
                          onBlur={() => setHover(null)}
                          onClick={() => setPicked(i)}
                          className={cn(
                            'group/bar flex h-full min-w-0 flex-1 cursor-pointer flex-col justify-end border-0 bg-transparent p-0 transition-opacity duration-(--duration-fast) ease-(--ease-out)',
                            !active && 'opacity-40 hover:opacity-75',
                          )}
                        >
                          <span
                            className={cn(
                              'flex w-full origin-bottom animate-[bar-grow_520ms_var(--ease-out)_both] flex-col-reverse gap-px overflow-hidden rounded-b-[1px]',
                              info.steps.length > 24
                                ? 'rounded-t-[2px]'
                                : 'rounded-t-[3px]',
                            )}
                            style={{
                              height: `${(s.input / ceiling) * 100}%`,
                              animationDelay: `${Math.min(i, 30) * 14}ms`,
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
                      );
                    })}
                  </div>
                </div>

                {/* Cache strip aligned with bars */}
                <div className={cn('mt-2 flex pr-12', barGap)}>
                  {info.steps.map((s, i) => (
                    <span
                      key={s.n}
                      className={cn(
                        'flex h-[3px] flex-1 overflow-hidden rounded-full bg-hairline-soft transition-opacity duration-(--duration-fast)',
                        shownIndex !== i && 'opacity-35',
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

                {/* Axis labels + cache legend */}
                <div className="mt-2 flex items-center justify-between pr-12 type-caption text-muted-soft">
                  <span>Call 1</span>
                  <span className="inline-flex items-center gap-3">
                    <span className="inline-flex items-center gap-1.5">
                      <Dot color={READ.color} /> {READ.label.toLowerCase()}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Dot color={WRITTEN.color} />{' '}
                      {WRITTEN.label.toLowerCase()}
                    </span>
                  </span>
                  <span>
                    {info.steps.length > 1 ? `Call ${info.steps.length}` : ''}
                  </span>
                </div>
              </div>

              {/* Interactive Segment Filter Strip — mirrors UsagePage's secondary telemetry strip */}
              <div
                className="grid divide-x divide-hairline-soft border-t border-hairline-soft bg-surface-soft/35 max-md:grid-cols-2!"
                style={{
                  gridTemplateColumns: `repeat(${segments.length}, minmax(0, 1fr))`,
                }}
              >
                {segments.map(s => {
                  const active = focus === s.key;
                  const val = shown.parts[s.key];

                  return (
                    <button
                      key={s.key}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setFocus(active ? null : s.key)}
                      className={cn(
                        'relative flex min-w-0 cursor-pointer flex-col items-start gap-0.5 px-3.5 py-2.5 text-left transition-colors duration-(--duration-fast)',
                        active ? 'bg-selected/60' : 'hover:bg-floor-hover/60',
                      )}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate type-caption text-muted-ink">
                        <Dot color={s.color} />
                        <span className="truncate">{s.label}</span>
                      </span>
                      <span className="flex items-baseline gap-1.5 tabular-nums">
                        <span className="type-small font-semibold text-ink">
                          {compact(val)}
                        </span>
                        <span className="type-caption text-muted-soft">
                          {percent(val, shownTotal)}
                        </span>
                      </span>
                      {active && (
                        <span className="absolute right-0 bottom-0 left-0 h-[2px] bg-ink" />
                      )}
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Prompt Breakdown Card — mirrors UsagePage's Breakdown table */}
            <section className="flex min-w-0 flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <h2 className="type-small font-semibold text-ink">
                    Sent to call {step.n}{' '}
                    <span className="font-normal text-muted-ink tabular-nums">
                      {compact(step.input)} tokens
                    </span>
                  </h2>
                  {focusedSegment && (
                    <button
                      type="button"
                      onClick={() => setFocus(null)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-(--radius-xs) border border-hairline bg-selected px-2 py-0.5 type-caption text-ink transition-colors hover:bg-floor-hover"
                    >
                      <Dot color={focusedSegment.color} />
                      <span>{focusedSegment.label}</span>
                      <XIcon size={11} className="text-muted-ink" />
                    </button>
                  )}
                </div>
              </div>

              <div className="overflow-hidden rounded-(--radius-card) border border-hairline-soft bg-surface-card">
                <div className="grid grid-cols-[minmax(0,1fr)_148px_84px_20px] items-center gap-3 border-b border-hairline-soft bg-surface-soft/30 px-4 py-2 type-caption text-muted-soft">
                  <span>Segment</span>
                  <span className="text-right">Share</span>
                  <span className="text-right">Tokens</span>
                  <span />
                </div>

                <div className="divide-y divide-hairline-soft">
                  {sentGroups.map(g => (
                    <SegmentGroupRow
                      key={`${picked}:${focus ?? ''}:${g.key}`}
                      group={g}
                      total={scoped.total}
                      defaultOpen={g.key === 'fresh' || g.key === focus}
                    />
                  ))}
                </div>
              </div>
            </section>

            {/* Call Output Card — mirrors UsagePage's Threads table */}
            {returnedItems.length > 0 && (
              <section className="flex min-w-0 flex-col gap-3">
                <div className="flex items-center justify-between gap-3">
                  <h2 className="type-small font-semibold text-ink">
                    Call {step.n} returned{' '}
                    <span className="font-normal text-muted-ink tabular-nums">
                      {returnedItems.length}{' '}
                      {returnedItems.length === 1 ? 'item' : 'items'}
                    </span>
                  </h2>
                </div>

                <div className="overflow-hidden rounded-(--radius-card) border border-hairline-soft bg-surface-card">
                  <div className="grid grid-cols-[minmax(0,1fr)_148px_84px_20px] items-center gap-3 border-b border-hairline-soft bg-surface-soft/30 px-4 py-2 type-caption text-muted-soft">
                    <span>Output</span>
                    <span className="text-right">Share</span>
                    <span className="text-right">Tokens</span>
                    <span />
                  </div>

                  <div className="flex flex-col py-1.5">
                    <PagedCardItems
                      items={returnedItems}
                      total={scoped.total}
                    />
                  </div>
                </div>
              </section>
            )}

            {/* Quiet footer summary */}
            <footer className="flex flex-wrap items-center gap-x-1.5 border-t border-hairline-soft pt-3 type-caption text-muted-soft tabular-nums">
              <span>
                Whole message: {info.steps.length}{' '}
                {info.steps.length === 1 ? 'call' : 'calls'} ·{' '}
                {compact(info.read)} read from cache · {compact(info.written)}{' '}
                written · {compact(info.outTokens)} out
                {info.steps.some(s => s.cost)
                  ? ` · ${usdCents(info.cost)}`
                  : ''}
              </span>
              {wholePlanNote && (
                <SubscriptionCostHint note={wholePlanNote} size={12} />
              )}
            </footer>
          </>
        )}
      </div>
    </div>
  );
}

function KpiCell({
  label,
  info,
  value,
  sub,
}: {
  label: string;
  info?: string | null;
  value: string;
  sub: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-5 py-3.5">
      <span className="inline-flex items-center gap-1 type-caption font-medium text-muted-ink">
        <span>{label}</span>
        {info && <SubscriptionCostHint asSpan size={11} note={info} />}
      </span>
      <span className="text-[22px] leading-7 font-semibold tracking-[-0.025em] whitespace-nowrap text-ink tabular-nums">
        {value}
      </span>
      <span className="truncate type-caption text-muted-soft tabular-nums">
        {sub}
      </span>
    </div>
  );
}

function Dot({color}: {color: string}) {
  return (
    <span className={cn('inline-block size-2 shrink-0 rounded-full', color)} />
  );
}

function ShareBar({
  share,
  pct,
  color,
}: {
  share: number;
  pct: string;
  color: string;
}) {
  return (
    <span className="flex items-center justify-end gap-2.5">
      <span
        aria-hidden
        className="h-1.5 w-20 overflow-hidden rounded-full bg-hairline-soft"
      >
        <span
          className={cn('block h-full rounded-full opacity-80', color)}
          style={{
            width: `${Math.min(100, Math.max(share * 100, share > 0 ? 2 : 0))}%`,
          }}
        />
      </span>
      <span className="w-8 text-right type-caption whitespace-nowrap text-muted-soft tabular-nums">
        {pct}
      </span>
    </span>
  );
}

function SegmentGroupRow({
  group,
  total,
  defaultOpen,
}: {
  group: {key: SegmentKey; label: string; color: string; items: Item[]};
  total: number;
  defaultOpen: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const size = group.items.reduce((a, i) => a + i.tokens, 0);
  const count = group.items.length;
  const share = total > 0 ? Math.min(size / total, 1) : 0;
  const noun =
    group.key === 'tools'
      ? count === 1
        ? 'definition'
        : 'definitions'
      : group.key === 'system' || group.key === 'memory'
        ? ''
        : count === 1
          ? 'message'
          : 'messages';

  if (count === 0) {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)_148px_84px_20px] items-center gap-3 px-4 py-2.5">
        <span className="flex min-w-0 items-center gap-2.5">
          <Dot color={group.color} />
          <span className="type-small font-medium text-ink">{group.label}</span>
          <span className="type-caption text-muted-soft">none</span>
        </span>
        <ShareBar share={0} pct="0%" color={group.color} />
        <span className="text-right type-small font-medium whitespace-nowrap text-muted-soft tabular-nums">
          0
        </span>
        <span />
      </div>
    );
  }

  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_148px_84px_20px] items-center gap-3 px-4 py-2.5 text-left transition-colors hover:bg-floor-hover"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Dot color={group.color} />
          <span className="truncate type-small font-medium text-ink">
            {group.label}
          </span>
          {noun && (
            <span className="shrink-0 type-caption text-muted-soft tabular-nums">
              {count} {noun}
            </span>
          )}
        </span>
        <ShareBar
          share={share}
          pct={percent(size, total)}
          color={group.color}
        />
        <span className="text-right type-small font-medium whitespace-nowrap text-ink tabular-nums">
          {compact(size)}
        </span>
        <span className="flex justify-end text-muted-soft">
          {open ? (
            <ChevronDownIcon size={13} />
          ) : (
            <ChevronRightIcon size={13} />
          )}
        </span>
      </button>

      {open && (
        <div className="flex flex-col border-t border-hairline-soft bg-surface-soft/15 py-1.5">
          <PagedCardItems items={group.items} total={total} nested />
        </div>
      )}
    </div>
  );
}

function PagedCardItems({
  items,
  total,
  nested = false,
}: {
  items: Item[];
  total: number;
  nested?: boolean;
}) {
  const [n, setN] = useState(PAGE);

  return (
    <>
      {items.slice(0, n).map(it => (
        <CardItemRow key={it.id} item={it} total={total} nested={nested} />
      ))}
      {items.length > n && (
        <button
          type="button"
          onClick={() => setN(n + PAGE)}
          className={cn(
            'flex w-full cursor-pointer items-center gap-1.5 py-2 type-caption text-muted-soft transition-colors hover:bg-floor-hover hover:text-ink',
            nested ? 'px-8' : 'px-4',
          )}
        >
          <ChevronDownIcon size={12} />
          <span>Show {items.length - n} more</span>
        </button>
      )}
    </>
  );
}

function CardItemRow({
  item,
  total,
  nested,
}: {
  item: Item;
  total: number;
  nested: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <div className="px-2.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
        className={cn(
          'group/item grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_148px_84px_20px] items-center gap-3 rounded-(--radius-sm) px-1.5 py-1.5 text-left transition-colors hover:bg-floor-hover',
          nested && 'pl-5',
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-14 shrink-0 text-[12px] whitespace-nowrap text-muted-soft">
            {item.label}
          </span>
          <span
            className={cn(
              'min-w-0 flex-1 truncate text-[12px] font-medium text-ink',
              item.monoSubject && 'font-mono',
            )}
          >
            {item.subject}
          </span>
          <PromptItemInlineMeta item={item} />
        </span>
        <span className="text-right font-mono text-[11.5px] whitespace-nowrap text-muted-soft tabular-nums">
          {percent(item.tokens, total)}
        </span>
        <span className="text-right font-mono text-[11.5px] whitespace-nowrap text-muted-ink tabular-nums">
          {compact(item.tokens)}
        </span>
        <span className="flex justify-end">
          <ChevronRightIcon
            size={12}
            className={cn(
              'shrink-0 text-muted-soft transition-[rotate,opacity] duration-(--duration-fast)',
              open
                ? 'rotate-90 text-ink opacity-100'
                : 'opacity-0 group-hover/item:opacity-100 [@media(hover:none)]:opacity-100',
            )}
          />
        </span>
      </button>

      {open && (
        <div className={cn('pb-1.5', nested ? 'pr-1.5 pl-5' : 'px-1.5')}>
          <PromptItemBody item={item} />
        </div>
      )}
    </div>
  );
}
