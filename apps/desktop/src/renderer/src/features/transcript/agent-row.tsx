import type {StepUsage} from '@n8n-werk/protocol';
import type {
  AgentTranscript,
  ModelPricing,
} from '@n8n-werk/protocol/host-api/types';
import {BotIcon, ChevronRightIcon, SquareIcon} from 'lucide-react';
import {type ReactNode, useContext, useEffect, useMemo, useState} from 'react';

import {CostTag} from '@/components/cost-tag';
import {CheckIcon, SpinnerIcon, XIcon} from '@/components/icons';
import {Markdown} from '@/components/markdown';
import {Badge} from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {costLabel, hasSubscriptionCost, totalCost} from '@/lib/cost';
import {host} from '@/lib/host';
import {ipcErrorMessage} from '@/lib/ipc-error';
import {cn} from '@/lib/utils';

import {
  ExpandedContext,
  isOpen,
  setOpen as keepOpen,
  toolKey,
} from './expanded';
import {formatDuration, type ToolItem} from './group-items';
import {type AgentInfo, emptyTranscript, reduce} from './transcript-reducer';
import {TranscriptView} from './transcript-view';

type Status = AgentInfo['status'];
type AgentCall = AgentInfo['tools'][number];

const STATUS_TEXT: Record<Status, string> = {
  running: 'Working',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Stopped',
  'step-limit': 'Ran out of steps',
  interrupted: 'Interrupted',
  'context-full': 'Context full',
};

/** How a subagent's call reads while it runs, and once it ran. */
const CALL_VERBS: Record<string, [string, string]> = {
  read_file: ['Reading', 'Read'],
  list_files: ['Listing', 'Listed'],
  search: ['Searching for', 'Searched for'],
  run_command: ['Running', 'Ran'],
  run_script: ['Running', 'Ran'],
};

/** Calls listed before the rest fold behind "Show earlier". */
const RECENT_CALLS = 6;

/** A `spawn_agent` call as the card shows it. */
interface AgentView {
  call: ToolItem;
  agent?: AgentInfo;
  status: Status;
  description: string;
  tokens: number;
  /** What its model calls cost in USD; null when the model's prices aren't known. */
  cost: number | null;
}

function view(call: ToolItem, pricing: ModelPricing | null): AgentView {
  const agent = call.agent;
  // Before the subagent reports in, there's only the call; afterwards everything comes from what it reported. A call the
  // user stopped before its subagent started never ran, so it's stopped rather than failed.
  const status: Status =
    agent?.status ??
    (call.stopped
      ? 'cancelled'
      : call.status === 'running'
        ? 'running'
        : call.status === 'ok'
          ? 'completed'
          : 'failed');

  return {
    call,
    agent,
    status,
    // Empty when the user stopped the model before it wrote one; the row says so instead.
    description: agent?.description || describeInput(call.input),
    tokens:
      agent?.steps.reduce((n, s) => n + s.inputTokens + s.outputTokens, 0) ?? 0,
    // Each call carries what it cost on the subagent's own model; only older ones are priced at the thread's.
    cost: agent?.steps.length ? totalCost(agent.steps, pricing) : null,
  };
}

/** Its cost as the rest of the transcript shows costs; tokens when the model's prices aren't known. */
function Spend({
  cost,
  tokens,
  label,
  steps,
}: {
  cost: number | null;
  tokens: number;
  label: string;
  /** The calls it sums, to say when they ran on a plan. */
  steps?: readonly StepUsage[];
}) {
  if (cost !== null)
    return (
      <CostTag
        usd={cost}
        subscription={Boolean(steps && hasSubscriptionCost(steps))}
      >
        {steps ? costLabel(steps, label) : label}
      </CostTag>
    );

  return tokens > 0 ? (
    <span className="tabular-nums">{formatTokens(tokens)} tokens</span>
  ) : null;
}

/**
 * Subagents the agent started together, in one card like the other rich items in a transcript: a header saying how they're
 * doing, and a panel with a row for each.
 */
export function AgentsCard({
  calls,
  pricing,
}: {
  calls: ToolItem[];
  pricing: ModelPricing | null;
}) {
  const agents = calls.map(c => view(c, pricing));
  const running = agents.filter(a => a.status === 'running').length;
  const done = agents.filter(a => a.status === 'completed').length;
  // Ones the user stopped are part of how things went; the warning is kept for ones that failed or ran out.
  const stopped = agents.filter(a => a.status === 'cancelled').length;
  const unfinished = agents.length - running - done - stopped;
  const tokens = agents.reduce((n, a) => n + a.tokens, 0);
  const cost = agents.some(a => a.cost !== null)
    ? agents.reduce((n, a) => n + (a.cost ?? 0), 0)
    : null;

  const progress = [
    running ? `${running} running` : null,
    done ? `${done} done` : null,
    stopped ? `${stopped} stopped` : null,
  ]
    .filter(Boolean)
    .join(', ');

  // Subagents started together usually share a model: name it once, or on each row when they don't. Ones recorded before
  // the model was saved ran on the thread's model, as far as can be told; their cost is priced on it too. Ones that never
  // started ran on nothing.
  const modelOf = (a: AgentView) =>
    a.agent ? (a.agent.model ?? pricing?.modelName) : undefined;

  const models = new Set(
    agents.flatMap(a => (modelOf(a) ? [modelOf(a)!] : [])),
  );

  const sharedModel = models.size === 1 ? [...models][0] : undefined;

  return (
    <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
      <div className="flex items-center gap-2 px-4 pt-2.5 pb-2 type-small font-medium text-ink">
        <BotIcon size={14} className="text-muted-ink" />
        {agents.length === 1 ? 'Subagent' : 'Subagents'}
        {progress && (
          <span className="type-caption font-normal text-muted-ink">
            · {progress}
          </span>
        )}
        {unfinished > 0 && (
          <Badge variant="warning">{unfinished} didn't finish</Badge>
        )}
        <span className="ml-auto flex items-center gap-2 type-caption font-normal text-muted-soft">
          {sharedModel && <ModelChip name={sharedModel} />}
          <Spend
            cost={cost}
            tokens={tokens}
            steps={agents.flatMap(a => a.agent?.steps ?? [])}
            label={
              agents.length === 1
                ? 'Cost of this subagent'
                : 'Cost of these subagents'
            }
          />
        </span>
      </div>
      <ul className="mx-2 mb-2 overflow-hidden rounded-[12px] border border-hairline-soft bg-surface">
        {agents.map(a => (
          <AgentRow
            key={a.call.id}
            agent={a}
            model={models.size > 1 ? modelOf(a) : undefined}
          />
        ))}
      </ul>
    </div>
  );
}

/** The model subagents ran on, as a quiet pill. */
function ModelChip({name}: {name: string}) {
  return (
    <span className="inline-flex h-5 max-w-[180px] items-center truncate rounded-full border border-hairline-soft bg-surface px-2 type-caption text-muted-ink">
      {name}
    </span>
  );
}

/** `model` is set when the card's subagents ran on different models, so each row names its own. */
function AgentRow({agent: a, model}: {agent: AgentView; model?: string}) {
  // Kept in the transcript's store too, so the row stays open when the finished turn's fold remounts it.
  const expanded = useContext(ExpandedContext);
  const key = toolKey(a.call.id);
  const [open, setOpen] = useState(() => isOpen(expanded, [key]));
  const [showTranscript, setShowTranscript] = useState(false);
  const {agent, status} = a;
  const running = status === 'running';
  const tools = agent?.tools ?? [];
  const latest = tools.at(-1);
  const duration =
    agent?.durationMs !== undefined && !running
      ? formatDuration(agent.durationMs)
      : null;

  const spend = a.cost !== null || a.tokens > 0;
  // A subagent stopped before it started has nothing to show when opened.
  const expandable = Boolean(agent || a.call.output);
  // Finished rows are just their title; the line under it is for live work, or why it stopped.
  // While the model is still writing the call there's no title yet; the title says it's spinning up, so no line under it.
  const subtitle = running ? (
    !a.description ? null : latest ? (
      <CallText call={latest} ongoing={latest.status === 'running'} />
    ) : (
      <span className="animate-thinking">Starting…</span>
    )
  ) : status === 'completed' ? null : status === 'cancelled' ? (
    // Without a title, the title itself says it was stopped.
    a.description ? (
      <span className="truncate text-muted-ink">
        {agent ? STATUS_TEXT.cancelled : 'Stopped before it started'}
      </span>
    ) : null
  ) : (
    <span className="truncate text-warning-ink">{STATUS_TEXT[status]}</span>
  );

  return (
    <li className="[&+&]:border-t [&+&]:border-hairline-soft">
      <button
        type="button"
        aria-expanded={expandable ? open : undefined}
        disabled={!expandable}
        onClick={() => {
          keepOpen(expanded, [key], !open);
          setOpen(!open);
        }}
        className={cn(
          'group flex w-full cursor-pointer gap-2.5 px-3 py-2.5 text-left transition-[background-color] duration-(--duration-fast) ease-(--ease-out) hover:bg-floor-hover disabled:cursor-default disabled:hover:bg-transparent',
          subtitle ? 'items-start' : 'items-center',
        )}
      >
        <StatusDot status={status} />
        <span className="flex min-w-0 flex-1 flex-col gap-px">
          {a.description ? (
            <span className="truncate type-small font-medium text-ink">
              {a.description}
            </span>
          ) : running ? (
            <span className="truncate type-small text-muted-ink">
              <span className="animate-thinking">Spinning up…</span>
            </span>
          ) : (
            <span className="truncate type-small text-muted-ink">
              Stopped before it started
            </span>
          )}
          {subtitle && (
            <span className="flex min-w-0 type-caption text-muted-ink">
              {subtitle}
            </span>
          )}
        </span>
        {(model || duration || spend) && (
          <span className="flex shrink-0 items-center gap-1.5 type-caption tabular-nums text-muted-soft">
            {model && <ModelChip name={model} />}
            {duration}
            {duration && spend && <span aria-hidden>·</span>}
            <Spend
              cost={a.cost}
              tokens={a.tokens}
              steps={a.agent?.steps}
              label="Cost of this subagent"
            />
          </span>
        )}
        {expandable && (
          <ChevronRightIcon
            size={14}
            className={cn(
              'shrink-0 text-muted-ink transition-transform duration-(--duration-fast) group-hover:text-ink',
              open && 'rotate-90',
            )}
          />
        )}
      </button>

      {open && expandable && (
        <div className="flex flex-col gap-3 pt-2 pr-3 pb-3 pl-[42px]">
          {agent?.resumed && (
            <p className="type-caption text-muted-ink">
              Resumed after an interruption.
            </p>
          )}
          {agent?.task && <Task text={agent.task} />}
          {tools.length > 0 && <CallList calls={tools} />}
          {!running && a.call.output && (
            <Section label="Report">
              <div className="rounded-[12px] border border-hairline-soft bg-surface-soft/50 px-3 py-2 type-small leading-[1.6] wrap-break-word text-body-strong">
                <Markdown text={a.call.output} />
              </div>
            </Section>
          )}
          {agent && (
            <button
              type="button"
              onClick={() => setShowTranscript(true)}
              className="inline-flex w-fit cursor-pointer items-center gap-1 type-caption font-medium text-muted-ink transition-[color] duration-(--duration-fast) hover:text-ink"
            >
              View full transcript
              <ChevronRightIcon size={12} />
            </button>
          )}
        </div>
      )}
      {showTranscript && agent && (
        <AgentTranscriptDialog
          agent={agent}
          onClose={() => setShowTranscript(false)}
        />
      )}
    </li>
  );
}

function StatusDot({status}: {status: Status}) {
  // Stopped by the user: the same quiet square as the turn's "Stopped." line. The warning is for ones that went wrong.
  const cancelled = status === 'cancelled';
  const stopped = !cancelled && status !== 'running' && status !== 'completed';

  return (
    <span
      className={cn(
        'mt-px inline-flex size-5 shrink-0 items-center justify-center rounded-full',
        stopped ? 'bg-warning-soft text-warning-ink' : 'bg-ink/10 text-ink',
      )}
    >
      {cancelled ? (
        <SquareIcon
          size={8}
          className="fill-current text-muted-ink opacity-70"
        />
      ) : status === 'running' ? (
        <SpinnerIcon size={12} />
      ) : stopped ? (
        <XIcon size={12} />
      ) : (
        <CheckIcon size={12} />
      )}
    </span>
  );
}

function Section({label, children}: {label: string; children: ReactNode}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="type-caption font-medium text-muted-soft">{label}</span>
      {children}
    </div>
  );
}

/** The brief the subagent got: two lines until asked for the rest. */
function Task({text}: {text: string}) {
  const [full, setFull] = useState(false);
  const long = text.length > 220 || text.includes('\n');

  return (
    <Section label="Task">
      <p
        className={cn(
          'type-small whitespace-pre-wrap text-muted-ink',
          !full && 'line-clamp-2',
        )}
      >
        {text}
      </p>
      {long && (
        <button
          type="button"
          onClick={() => setFull(f => !f)}
          className="w-fit cursor-pointer type-caption text-muted-soft transition-[color] duration-(--duration-fast) hover:text-ink"
        >
          {full ? 'Show less' : 'Show more'}
        </button>
      )}
    </Section>
  );
}

/** What the subagent did, newest last; older calls fold away so a long run stays readable. */
function CallList({calls}: {calls: AgentCall[]}) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : Math.max(0, calls.length - RECENT_CALLS);

  return (
    <Section label="Activity">
      <ul className="flex flex-col gap-1">
        {hidden > 0 && (
          <li>
            <button
              type="button"
              onClick={() => setAll(true)}
              className="cursor-pointer type-caption text-muted-soft transition-[color] duration-(--duration-fast) hover:text-ink"
            >
              Show {hidden} earlier {hidden === 1 ? 'call' : 'calls'}
            </button>
          </li>
        )}
        {calls.slice(hidden).map(c => (
          <li
            key={c.id}
            className="flex min-w-0 items-center gap-2 type-caption"
          >
            <span className="flex size-3.5 shrink-0 items-center justify-center text-muted-soft">
              {c.status === 'running' ? (
                <SpinnerIcon size={10} />
              ) : c.status === 'error' ? (
                <XIcon size={10} className="text-warning-ink" />
              ) : (
                <CheckIcon size={10} />
              )}
            </span>
            <CallText call={c} ongoing={c.status === 'running'} />
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** "Read" and what the call was about: a path drawn like the rest of the app's paths, or a pattern or command. */
function CallText({call, ongoing}: {call: AgentCall; ongoing: boolean}) {
  const verbs = CALL_VERBS[call.tool];
  const verb = verbs
    ? verbs[ongoing ? 0 : 1]
    : capitalize(call.tool.replace(/_/g, ' '));

  return (
    <span className="flex min-w-0 items-baseline gap-1.5">
      <span
        className={cn('shrink-0 text-muted-ink', ongoing && 'animate-thinking')}
      >
        {verb}
      </span>
      {call.subject && (
        <Subject
          text={call.subject}
          path={call.tool === 'read_file' || call.tool === 'list_files'}
        />
      )}
      {call.status === 'error' && call.summary && (
        <span className="min-w-0 shrink truncate text-warning-ink">
          - {call.summary}
        </span>
      )}
    </span>
  );
}

function Subject({text, path}: {text: string; path: boolean}) {
  const slash = text.lastIndexOf('/');

  if (!path || slash === -1) {
    return (
      <span className="min-w-0 truncate font-mono text-[11.5px] text-ink">
        {text}
      </span>
    );
  }

  return (
    <span className="min-w-0 truncate font-mono text-[11.5px]" title={text}>
      <span className="text-muted-ink">{text.slice(0, slash + 1)}</span>
      <span className="font-semibold text-ink">{text.slice(slash + 1)}</span>
    </span>
  );
}

/** Everything the subagent did, read from what it saved: its own messages, tool calls and results. */
function AgentTranscriptDialog({
  agent,
  onClose,
}: {
  agent: AgentInfo;
  onClose: () => void;
}) {
  const [saved, setSaved] = useState<AgentTranscript | null | undefined>(
    undefined,
  );

  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    host
      .getAgentTranscript(agent.threadId, agent.agentId)
      .then(t => live && setSaved(t))
      .catch(err => live && setError(ipcErrorMessage(err)));

    return () => {
      live = false;
    };
  }, [agent.threadId, agent.agentId]);

  const transcript = useMemo(
    () =>
      saved
        ? reduce(emptyTranscript, {type: 'load', events: saved.events})
        : null,
    [saved],
  );

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>{agent.description}</DialogTitle>
          <DialogDescription>
            {capitalize(agent.agent)} subagent
            {agent.model ? ` on ${agent.model}` : ''} ·{' '}
            {STATUS_TEXT[saved?.status ?? agent.status]}
            {saved
              ? ` · ${formatTokens(saved.usage.inputTokens + saved.usage.outputTokens)} tokens`
              : ''}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <p className="type-small text-error-ink">{error}</p>
        ) : saved === null ? (
          <p className="type-small text-muted-ink">
            This subagent's transcript wasn't saved.
          </p>
        ) : transcript ? (
          <div className="-mx-6">
            <TranscriptView
              items={transcript.items}
              running={false}
              pricing={null}
              onAnswer={async () => {}}
            />
          </div>
        ) : (
          <SpinnerIcon size={14} className="text-muted-ink" />
        )}
      </DialogContent>
    </Dialog>
  );
}

function describeInput(input: unknown): string {
  const d =
    input && typeof input === 'object'
      ? (input as {description?: unknown}).description
      : undefined;

  return typeof d === 'string' ? d : '';
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n);
}
