import type {
  ContextMessage,
  ThreadContext,
} from '@n8n-werk/protocol/host-api/types';
import {useMemo, useState} from 'react';

import {CodePre} from '@/components/code-block';
import {ChevronRightIcon} from '@/components/icons';
import {cn} from '@/lib/utils';

import {
  callsOf,
  compact,
  json,
  percent,
  replyText,
  tokens,
  typedText,
} from './context-model';
import {
  SEGMENTS,
  type SegmentKey,
  type StepInfo,
  type TurnInfo,
} from './turn-model';

const PAGE = 12;
/** An opened item shows this much of its text; past it, the code box gets slow and nobody reads on. */
const SHOWN_CHARS = 20_000;

interface Item {
  id: string;
  label: string;
  subject: string;
  segment: SegmentKey;
  tokens: number;
  body: string;
}

const firstLine = (s: string) => s.trim().split('\n')[0] ?? '';

/** A user message as text: what you typed, with the blocks n8n Werk put around it, in the order they were sent. */
const userBody = (m: ContextMessage) =>
  typeof m.content === 'string'
    ? m.content
    : m.content
        .map(p => (p.type === 'text' ? String(p.text ?? '') : `[${p.type}]`))
        .join('\n\n');

/**
 * The message the model's view started with when observations stood in for the earlier ones: the observations, and
 * mid-turn the context and the request, sent as one user message ahead of `info.replaced`. Null without observations.
 */
function leadOf(
  info: TurnInfo,
  context: ThreadContext,
): {index: number; message: ContextMessage} | null {
  if (!info.observations) return null;
  const lead = context.leads?.find(l => l.from === info.replaced);
  if (!lead) return null;
  // Mid-turn, its wording changes once a later turn has started.
  const finished = context.messages
    .slice(info.replaced, info.end)
    .some(m => m.role === 'user');

  return {
    index: Math.min(info.replaced, info.user),
    message: finished ? lead.after : lead.during,
  };
}

/** The messages in `[from, to)`, in order; `lead` stands in for the message at its index, as it was sent. */
function messageItems(
  context: ThreadContext,
  from: number,
  to: number,
  user: number,
  scale = 1,
  lead: {index: number; message: ContextMessage} | null = null,
): Item[] {
  const items: Item[] = [];

  for (let i = from; i < to; i++) {
    const m = context.messages[i]!;
    let body = typeof m.content === 'string' ? m.content : json(m.content);
    let label = 'Result';
    let subject = '';

    if (m.role === 'user') {
      label = 'You';
      subject = firstLine(typedText(m));
      if (lead?.index === i) {
        body = userBody(lead.message);
        subject = `${subject} · with observations`;
      } else body = userBody(m);
      // Sized as stored; what n8n Werk added for observations is counted under Observations.
    } else if (m.role === 'assistant') {
      const calls = callsOf(m);
      label = calls.length ? 'Called' : 'Replied';
      subject = calls.length ? calls.join(', ') : firstLine(replyText(m));
    } else if (typeof m.content !== 'string') {
      const part = m.content[0] as {toolName?: unknown} | undefined;
      subject = typeof part?.toolName === 'string' ? part.toolName : '';
    }

    items.push({
      id: `m:${i}`,
      label,
      subject,
      segment: i >= user ? 'fresh' : 'history',
      tokens: Math.round(tokens(body.length) * scale),
      body,
    });
  }

  return items;
}

/** Every piece of the turn's prompt, in the order the model was sent them. */
function itemsOf(info: TurnInfo, context: ThreadContext): Item[] {
  return [
    {
      id: 'system',
      label: 'System',
      subject: firstLine(context.system),
      segment: 'system',
      tokens: Math.round(tokens(context.system.length) * info.scale),
      body: context.system,
    },
    ...context.tools.map(t => {
      const body = json(t);

      return {
        id: `tool:${t.name}`,
        label: 'Tool',
        subject: t.name,
        segment: 'tools' as const,
        tokens: Math.round(tokens(body.length) * info.scale),
        body,
      };
    }),
    ...(info.observations
      ? [
          {
            id: 'observations',
            label: 'Memory',
            subject: firstLine(info.observations),
            segment: 'memory' as const,
            tokens: info.sizes.memory,
            body: info.observations,
          },
        ]
      : []),
    // Messages the observations stand in for weren't sent, so they start after those.
    // Mid-turn, the turn's request still leads, ahead of the steps the observations didn't cover.
    ...(info.replaced > info.user
      ? messageItems(
          context,
          info.user,
          info.user + 1,
          info.user,
          info.scale,
          leadOf(info, context),
        )
      : []),
    ...messageItems(
      context,
      info.replaced,
      info.end,
      info.user,
      info.scale,
      leadOf(info, context),
    ),
  ];
}

const colorOf = (k: SegmentKey) => SEGMENTS.find(s => s.key === k)!.color;

/** The pieces of the prompt in order, `focus`'s only when set, a page at a time like the thread loads. */
export function PromptItems({
  info,
  context,
  focus,
  step,
}: {
  info: TurnInfo;
  context: ThreadContext;
  focus: SegmentKey | null;
  /** When set, only what this call produced: its tool calls and their results. */
  step?: StepInfo;
}) {
  const items = useMemo(
    () =>
      step
        ? messageItems(context, step.from, step.to, info.user, step.scale)
        : itemsOf(info, context),
    [info, context, step],
  );

  if (step) return <Paged items={items} total={info.total} />;

  // The whole prompt, grouped by part so a hundred tool definitions and old messages don't read as one long list.
  const groups = SEGMENTS.map(s => ({
    ...s,
    items: items.filter(i => i.segment === s.key),
  })).filter(
    // Earlier messages keep their row when there are none, so it's clear they weren't sent.
    g =>
      (g.items.length > 0 || g.key === 'history') &&
      (!focus || g.key === focus),
  );

  return (
    <div className="flex flex-col">
      {groups.map(g => (
        <Group
          key={g.key}
          group={g}
          total={info.total}
          open={g.key === 'fresh' || g.key === focus}
        />
      ))}
    </div>
  );
}

function Group({
  group,
  total,
  open,
}: {
  group: {key: SegmentKey; label: string; color: string; items: Item[]};
  total: number;
  open: boolean;
}) {
  const size = group.items.reduce((a, i) => a + i.tokens, 0);
  const count = group.items.length;
  const noun =
    group.key === 'tools'
      ? 'definitions'
      : group.key === 'system' || group.key === 'memory'
        ? ''
        : 'messages';

  if (count === 0)
    return (
      <div className="flex items-center gap-2 py-1.5 pr-2.5 pl-1.5 type-small">
        <span className={cn('size-1.5 shrink-0 rounded-full', group.color)} />
        <span className="font-medium text-ink">{group.label}</span>
        <span className="text-muted-soft">none</span>
        <span className="ml-auto w-9 shrink-0 text-right font-mono text-[11.5px] text-muted-soft tabular-nums">
          0%
        </span>
        <span className="w-12 shrink-0 text-right font-mono text-[11.5px] text-muted-ink tabular-nums">
          0
        </span>
        <span className="w-3 shrink-0" />
      </div>
    );

  return (
    <details className="group/part type-small" open={open}>
      <summary className="group/head flex cursor-pointer list-none items-center gap-2 rounded-(--radius-sm) py-1.5 pr-2.5 pl-1.5 transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover [&::-webkit-details-marker]:hidden">
        <span className={cn('size-1.5 shrink-0 rounded-full', group.color)} />
        <span className="font-medium text-ink">{group.label}</span>
        {noun && (
          <span className="text-muted-soft tabular-nums">
            {count} {noun}
          </span>
        )}
        <span className="ml-auto w-9 shrink-0 text-right font-mono text-[11.5px] text-muted-soft tabular-nums">
          {percent(size, total)}
        </span>
        <span className="w-12 shrink-0 text-right font-mono text-[11.5px] text-muted-ink tabular-nums">
          {compact(size)}
        </span>
        <ChevronRightIcon
          size={12}
          className="shrink-0 transition-[rotate] duration-(--duration-fast) ease-(--ease-out) group-open/part:rotate-90"
        />
      </summary>
      <div className="ml-3 border-hairline border-l pl-1.5">
        <Paged items={group.items} total={total} />
      </div>
    </details>
  );
}

/** Items a page at a time, like the thread loads. */
function Paged({items, total}: {items: Item[]; total: number}) {
  const [n, setN] = useState(PAGE);

  return (
    <div className="flex flex-col">
      {items.slice(0, n).map(it => (
        <ItemRow key={it.id} item={it} total={total} />
      ))}
      {items.length > n && (
        <button
          type="button"
          onClick={() => setN(n + PAGE)}
          className="flex w-fit cursor-pointer items-center gap-1.5 px-1.5 py-[3px] type-small text-muted-soft transition-[color] duration-(--duration-fast) ease-(--ease-out) hover:text-ink"
        >
          <ChevronRightIcon size={12} className="rotate-90" />
          {items.length - n} more
        </button>
      )}
    </div>
  );
}

/** One piece of the prompt, laid out like a tool call in the thread. */
function ItemRow({item, total}: {item: Item; total: number}) {
  // Mounted on first open: closed <details> content still renders, and the bodies can be long.
  const [opened, setOpened] = useState(false);

  return (
    <details
      className="group/tool type-small"
      onToggle={e => e.currentTarget.open && setOpened(true)}
    >
      <summary className="group/summary flex cursor-pointer list-none items-center gap-2 rounded-(--radius-sm) py-1.5 pr-2.5 pl-1.5 text-muted-ink transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover [&::-webkit-details-marker]:hidden">
        <span
          className={cn(
            'size-1.5 shrink-0 rounded-full opacity-75',
            colorOf(item.segment),
          )}
        />
        <span className="min-w-14 shrink-0 text-[12px] whitespace-nowrap text-muted-soft">
          {item.label}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] font-medium text-ink">
          {item.subject}
        </span>
        <span className="w-9 shrink-0 text-right font-mono text-[11.5px] text-muted-soft tabular-nums">
          {percent(item.tokens, total)}
        </span>
        <span className="w-12 shrink-0 text-right font-mono text-[11.5px] text-muted-ink tabular-nums">
          {compact(item.tokens)}
        </span>
        <ChevronRightIcon
          size={12}
          className="shrink-0 opacity-0 transition-[rotate,opacity] duration-(--duration-fast) ease-(--ease-out) group-open/tool:rotate-90 group-open/tool:opacity-100 group-hover/summary:opacity-100"
        />
      </summary>
      {opened && (
        <CodePre className="mt-1.5 mr-0 mb-2 ml-1.5">
          {item.body.slice(0, SHOWN_CHARS)}
        </CodePre>
      )}
    </details>
  );
}
