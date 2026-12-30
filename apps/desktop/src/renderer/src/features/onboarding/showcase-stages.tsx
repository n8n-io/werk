import {
  AppWindowIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ClockIcon,
  GitCommitHorizontalIcon,
  BlocksIcon,
  CalendarClockIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  FileCode2Icon,
  HandIcon,
  LockIcon,
  Maximize2Icon,
  MessageCircleIcon,
  MessageSquareIcon,
  PlugIcon,
  RotateCwIcon,
  TerminalIcon,
  ZapIcon,
} from 'lucide-react';
import {useState} from 'react';
import {
  siFigma,
  siGmail,
  siGooglecalendar,
  siGoogledrive,
  siLinear,
  siNotion,
  type SimpleIcon,
} from 'simple-icons';

import {Button} from '@/components/ui/button';
import {BotFace} from '@/features/bots/bot-face';
import {MemoryProposalCard} from '@/features/memory/memory-proposal-card';
import {RunCard} from '@/features/threads/started-card';
import {ViewCard} from '@/features/views/view-card';
import {cn} from '@/lib/utils';

import type {FeatureId} from './showcase-features';

function BrandGlyph({icon, className}: {icon: SimpleIcon; className?: string}) {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden
      className={cn('size-3.5 shrink-0', className)}
      fill="currentColor"
    >
      <path d={icon.path} />
    </svg>
  );
}

/** Real n8n Werk `@` mention chip from `mention-chip-style.ts`. */
function AppMention({icon, label}: {icon: SimpleIcon; label: string}) {
  return (
    <span className="mx-px inline-flex items-center gap-1 rounded-[6px] bg-ink/10 py-px pr-1.5 pl-1 align-baseline text-[12px] font-medium whitespace-nowrap text-ink shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--color-ink)_14%,transparent)]">
      <BrandGlyph icon={icon} className="size-3 text-ink/85" />
      {label}
    </span>
  );
}

/** Real n8n Werk user message bubble (`rounded-[20px] rounded-br-[6px] bg-surface-strong`). */
function UserBubble({children}: {children: React.ReactNode}) {
  return (
    <div className="ml-auto max-w-[86%] rounded-[20px] rounded-br-[6px] bg-surface-strong px-4 py-2.5 text-[12.5px] leading-[1.52] text-ink">
      {children}
    </div>
  );
}

const SAMPLE_VIEW_INPUT = {
  title: 'Weekly pulse',
  icon: 'chart',
  meta: 'Last 6 months',
  source: 'Stripe · Linear',
  spec: {
    root: 'tabs',
    elements: {
      tabs: {
        type: 'Tabs',
        props: {
          tabs: [
            {label: 'Revenue', value: '$48.2k'},
            {label: 'Support', value: '14m avg'},
          ],
          selected: 0,
        },
        children: ['revenueStack', 'supportStack'],
      },
      revenueStack: {
        type: 'Stack',
        props: {},
        children: ['revStats', 'revChart'],
      },
      revStats: {
        type: 'Stats',
        props: {
          items: [
            {label: 'MRR', value: '$48.2k', change: '+22%', good: true},
            {label: 'Net expansion', value: '116%', change: '+4%', good: true},
            {label: 'Churn', value: '1.4%', change: '-0.3%', good: true},
          ],
        },
      },
      revChart: {
        type: 'Chart',
        props: {
          type: 'line',
          values: [34, 37, 39, 43, 45, 48.2],
          labels: ['Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
          good: true,
        },
      },
      supportStack: {
        type: 'Stack',
        props: {},
        children: ['supportStats', 'supportChart'],
      },
      supportStats: {
        type: 'Stats',
        props: {
          items: [
            {label: 'First reply', value: '14m', change: '-6m', good: true},
            {label: 'Resolved', value: '312', change: '+19%', good: true},
            {label: 'CSAT', value: '98%', change: '+1.2%', good: true},
          ],
        },
      },
      supportChart: {
        type: 'Chart',
        props: {
          type: 'bar',
          values: [42, 58, 51, 64, 55, 42],
          labels: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
          good: true,
        },
      },
    },
  },
};

type DiagramNodeId = 'client' | 'auth' | 'billing' | 'stripe' | 'webhook';

const DIAGRAM_NODES: Record<
  DiagramNodeId,
  {
    label: string;
    sub: string;
    detail: string;
    x: number;
    y: number;
    w: number;
    accent: string;
  }
> = {
  client: {
    label: 'Client',
    sub: 'POST /checkout',
    detail: 'Submits plan choice with idempotency key from the browser.',
    x: 16,
    y: 68,
    w: 98,
    accent: '#94a3b8',
  },
  auth: {
    label: 'Auth guard',
    sub: 'verify JWT',
    detail: 'Validates session token and checks billing role.',
    x: 146,
    y: 68,
    w: 98,
    accent: '#38bdf8',
  },
  billing: {
    label: 'Billing API',
    sub: 'create intent',
    detail: 'Creates pending invoice and opens a Stripe PaymentIntent.',
    x: 276,
    y: 68,
    w: 102,
    accent: '#a78bfa',
  },
  stripe: {
    label: 'Stripe',
    sub: 'charge card',
    detail: 'Processes payment and emits payment_intent.succeeded.',
    x: 416,
    y: 20,
    w: 108,
    accent: '#34d399',
  },
  webhook: {
    label: 'Webhook',
    sub: 'unlock plan',
    detail: 'Verifies signature, marks invoice paid, and upgrades seats.',
    x: 416,
    y: 118,
    w: 108,
    accent: '#fbbf24',
  },
};

export function ShowcaseStage({id, subTab}: {id: FeatureId; subTab: string}) {
  const [activityOpen, setActivityOpen] = useState(true);
  const [activeTrigger, setActiveTrigger] = useState<
    'finished' | 'commit' | 'needs-user'
  >('finished');

  const [memoryState, setMemoryState] = useState<
    'pending' | 'saved' | 'dismissed'
  >('pending');

  const [memoryResetKey, setMemoryResetKey] = useState(0);
  const [memoryText, setMemoryText] = useState(
    'Keep weekly updates short and avoid meetings before 10:30 AM.',
  );

  const [modEnabled, setModEnabled] = useState(true);
  const [linearDone, setLinearDone] = useState<Record<string, boolean>>({
    'ENG-418': true,
    'ENG-422': false,
    'ENG-431': false,
  });

  const [startedIssue, setStartedIssue] = useState<string | null>(null);
  const [activeRailMod, setActiveRailMod] = useState<'hub' | 'threads'>('hub');
  const [deployChecks, setDeployChecks] = useState<Record<string, boolean>>({
    tests: true,
    migrations: true,
    notes: false,
  });

  const [expandedProto, setExpandedProto] = useState<'a' | 'b' | null>(null);
  const [chosenProto, setChosenProto] = useState<'a' | 'b' | null>(null);
  const [billingYearly, setBillingYearly] = useState(true);
  const [teamSeats, setTeamSeats] = useState(8);
  const [activeDiagramNode, setActiveDiagramNode] =
    useState<DiagramNodeId>('billing');

  const [browserMode, setBrowserMode] = useState<'agent' | 'takeover'>('agent');
  const [selectedInvoice, setSelectedInvoice] = useState<string>('INV-4092');
  const [terminalTab, setTerminalTab] = useState<'tests' | 'server'>('tests');
  const [annotationSent, setAnnotationSent] = useState(false);

  switch (id) {
    case 'bots-team': {
      const mode = subTab || 'spawn';

      if (mode === 'team') {
        return (
          <div className="flex h-full flex-col justify-center gap-3 px-6 py-5 animate-in fade-in duration-150">
            <div className="flex items-center justify-between gap-2 text-[12px] text-muted-soft">
              <div className="flex min-w-0 items-center gap-2">
                <BotFace
                  face="citrus"
                  shape="cushion"
                  mood="working"
                  size={20}
                  seed="weekly-digest"
                />
                <span className="font-medium text-ink">Weekly Digest</span>
                <span>asked</span>
                <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                  <BotFace
                    face="lagoon"
                    shape="orb"
                    mood="done"
                    size={16}
                    seed="customer-inbox"
                  />
                  Customer Inbox
                </span>
              </div>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-hairline-soft bg-surface px-2 py-0.5 text-[10.5px] text-muted-soft">
                <CalendarClockIcon className="size-3" />
                Every Friday
              </span>
            </div>

            {/* Real BotThreadMessage card */}
            <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
              <div className="flex items-center gap-2 px-4 pt-2.5 pb-2">
                <BotFace
                  face="lagoon"
                  shape="orb"
                  mood="done"
                  size={16}
                  seed="customer-inbox"
                />
                <span className="text-[12.5px] font-medium text-ink">
                  Customer Inbox
                </span>
                <span className="ml-auto inline-flex h-5 items-center rounded-full border border-hairline-soft bg-surface px-2 text-[10.5px] text-muted-ink">
                  Bot
                </span>
              </div>
              <div className="mx-2 mb-2 rounded-[12px] border border-hairline-soft bg-surface px-3.5 py-2.5 text-[12.5px] leading-[1.55] text-prose">
                6 customers asked about invoice receipts across Gmail and Slack
                this week, our top support question by far.
              </div>
            </div>

            <div className="flex items-center gap-2 px-1 text-[12px] text-muted-soft">
              <span className="font-medium text-ink">Weekly Digest</span>
              <span>handed off to</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-ink">
                <BotFace
                  face="iris"
                  shape="puff"
                  mood="done"
                  size={16}
                  seed="docs-writer"
                />
                Docs Writer
              </span>
            </div>

            {/* Real BotThreadMessage card */}
            <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
              <div className="flex items-center gap-2 px-4 pt-2.5 pb-2">
                <BotFace
                  face="iris"
                  shape="puff"
                  mood="done"
                  size={16}
                  seed="docs-writer"
                />
                <span className="text-[12.5px] font-medium text-ink">
                  Docs Writer
                </span>
                <span className="ml-auto inline-flex h-5 items-center rounded-full border border-hairline-soft bg-surface px-2 text-[10.5px] text-muted-ink">
                  Bot
                </span>
              </div>
              <div className="mx-2 mb-2 rounded-[12px] border border-hairline-soft bg-surface px-3.5 py-2.5 text-[12.5px] leading-[1.55] text-prose">
                Published an invoice receipt guide in Help Center and shared the
                link so Customer Inbox can reply with it.
              </div>
            </div>
          </div>
        );
      }

      if (mode === 'trigger') {
        const triggerExample =
          activeTrigger === 'commit'
            ? {
                eventKind: 'New code saved',
                eventIcon: GitCommitHorizontalIcon,
                eventTitle: 'Fix checkout double-charge bug',
                botName: 'Release Notes',
                botFace: 'iris' as const,
                botShape: 'puff' as const,
                botSeed: 'release-notes',
                result:
                  'Added a short summary to the Q4 Release Notes draft for customers.',
              }
            : activeTrigger === 'needs-user'
              ? {
                  eventKind: 'Waiting for your reply',
                  eventIcon: ClockIcon,
                  eventTitle: 'Vendor contract review',
                  botName: 'Focus Helper',
                  botFace: 'citrus' as const,
                  botShape: 'cushion' as const,
                  botSeed: 'focus-helper',
                  result:
                    'Sent you a quick Slack message with the one question waiting for your OK.',
                }
              : {
                  eventKind: 'Thread finished',
                  eventIcon: MessageSquareIcon,
                  eventTitle: 'Customer interview notes (8 calls)',
                  botName: 'Notes Archiver',
                  botFace: 'moss' as const,
                  botShape: 'drop' as const,
                  botSeed: 'notes-archiver',
                  result:
                    'Saved the 3 main takeaways to Notion → Weekly Insights and linked the thread.',
                };

        const EventIcon = triggerExample.eventIcon;

        return (
          <div className="flex h-full flex-col justify-center gap-4 px-6 py-5 animate-in fade-in duration-150">
            <div className="flex flex-col items-center">
              {/* Simple, plain-English event row */}
              <div className="flex w-full items-center gap-3 rounded-[14px] border border-hairline-soft bg-surface px-4 py-3">
                <EventIcon className="size-4 shrink-0 text-muted-ink" />
                <div className="min-w-0 flex-1 truncate text-[13px] text-muted-ink">
                  <span className="font-medium text-ink">
                    {triggerExample.eventKind}:
                  </span>{' '}
                  {triggerExample.eventTitle}
                </div>
              </div>

              {/* Simple trigger arrow */}
              <div className="flex items-center gap-1.5 py-2 text-[11px] text-muted-soft">
                <ArrowDownIcon className="size-3" />
                <ZapIcon className="size-3 text-muted-ink" />
                <span>Wakes up bot automatically</span>
              </div>

              {/* Bot response */}
              <div className="w-full overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
                <div className="flex items-center gap-2 px-4 pt-2.5 pb-2">
                  <BotFace
                    face={triggerExample.botFace}
                    shape={triggerExample.botShape}
                    mood="done"
                    size={18}
                    seed={triggerExample.botSeed}
                  />
                  <span className="text-[12.5px] font-medium text-ink">
                    {triggerExample.botName}
                  </span>
                  <span className="ml-auto inline-flex h-5 items-center rounded-full border border-hairline-soft bg-surface px-2 text-[10.5px] text-muted-ink">
                    Bot
                  </span>
                </div>
                <div className="mx-2 mb-2 rounded-[12px] border border-hairline-soft bg-surface px-3.5 py-2.5 text-[12.5px] leading-[1.55] text-prose">
                  {triggerExample.result}
                </div>
              </div>
            </div>

            {/* Quiet example switcher */}
            <div className="flex items-center justify-center gap-1.5 text-[11px] text-muted-soft">
              <span>Example:</span>
              {(
                [
                  {id: 'finished', label: 'Thread finishes'},
                  {id: 'commit', label: 'Code saved'},
                  {id: 'needs-user', label: 'Waiting on you'},
                ] as const
              ).map(item => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTrigger(item.id)}
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 transition-colors',
                    activeTrigger === item.id
                      ? 'border-hairline bg-surface-card font-medium text-ink'
                      : 'border-transparent hover:text-ink',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>
        );
      }

      // Default: Real Thread transcript slice (startup worker cross-app workflow)
      return (
        <div className="flex h-full flex-col justify-center gap-4 px-6 py-5 animate-in fade-in duration-150">
          <UserBubble>
            Prep for tomorrow&apos;s Acme Corp renewal: pull recent emails,
            check their Linear requests, and draft a brief in Notion
          </UserBubble>

          {/* Real quiet activity summary line (click to expand) */}
          <div className="px-1">
            <button
              type="button"
              onClick={() => setActivityOpen(o => !o)}
              className="group inline-flex flex-wrap items-center gap-1.5 text-[12px] text-muted-ink transition-colors hover:text-ink"
            >
              <ChevronRightIcon
                className={cn(
                  'size-3.5 text-muted-soft transition-transform duration-150',
                  activityOpen && 'rotate-90',
                )}
              />
              <BrandGlyph icon={siGmail} className="size-3 text-muted-soft" />
              <span>Gmail</span>
              <span className="text-muted-soft/60">·</span>
              <BrandGlyph icon={siLinear} className="size-3 text-muted-soft" />
              <span>Linear</span>
              <span className="text-muted-soft/60">·</span>
              <BrandGlyph icon={siNotion} className="size-3 text-muted-soft" />
              <span>Notion</span>
              <span className="text-muted-soft/60">·</span>
              <BrandGlyph
                icon={siGooglecalendar}
                className="size-3 text-muted-soft"
              />
              <span>Calendar</span>
            </button>

            {activityOpen && (
              <div className="mt-2 ml-1.5 space-y-1.5 border-l border-hairline-soft pl-3.5 text-[12px]">
                <div className="flex items-center gap-2 text-muted-ink">
                  <BrandGlyph
                    icon={siGmail}
                    className="size-3 text-muted-soft"
                  />
                  <span>
                    Read <span className="text-ink">6 recent emails</span> from
                    Acme Corp
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 text-muted-ink">
                  <span className="flex items-center gap-2">
                    <BrandGlyph
                      icon={siLinear}
                      className="size-3 text-muted-soft"
                    />
                    <span>Checked 3 open customer requests</span>
                  </span>
                  <span className="shrink-0 text-[11px] text-success-ink">
                    2 shipped
                  </span>
                </div>
                <div className="flex items-center gap-2 text-muted-ink">
                  <BrandGlyph
                    icon={siNotion}
                    className="size-3 text-muted-soft"
                  />
                  <span>
                    Drafted{' '}
                    <span className="text-ink">Acme Corp Q4 Renewal Brief</span>
                  </span>
                </div>
                <div className="flex items-center gap-2 text-muted-ink">
                  <BrandGlyph
                    icon={siGooglecalendar}
                    className="size-3 text-muted-soft"
                  />
                  <span>
                    Attached brief to{' '}
                    <span className="text-ink">
                      Thu 10:00 AM · Renewal call
                    </span>
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Plain prose assistant reply directly on canvas */}
          <div className="space-y-2.5 px-1">
            <p className="text-[13px] leading-[1.6] text-prose">
              Your <span className="font-medium text-ink">Acme Corp</span> brief
              is ready in Notion. They flagged invoice PDFs twice last month
              (now shipped), and their seat upgrade request is in progress.
            </p>
            <div className="inline-flex items-center gap-1.5 rounded-lg border border-hairline-soft bg-surface px-2.5 py-1 text-[11.5px] text-muted-ink">
              <CalendarClockIcon className="size-3.5 shrink-0 text-muted-soft" />
              <span>
                Scheduled follow-up · Tomorrow 9:00 AM · Send 3-bullet call prep
              </span>
            </div>
          </div>
        </div>
      );
    }

    case 'memory': {
      const memoryProposal = {
        domain: 'memory' as const,
        origin: 'user' as const,
        scope: {kind: 'user' as const},
        change: {
          kind: 'add' as const,
          fields: {
            topic: 'preferences',
            text: memoryText,
            confidence: 'observed' as const,
          },
        },
        reason: 'Applies to future threads.',
      };

      const proposalStatus =
        memoryState === 'saved'
          ? ('approved' as const)
          : memoryState === 'dismissed'
            ? ('rejected' as const)
            : ('pending' as const);

      return (
        <div className="flex h-full flex-col justify-center gap-4 px-6 py-5 animate-in fade-in duration-150">
          <UserBubble>
            Keep weekly updates short, and never book meetings before 10:30 AM.
          </UserBubble>

          <MemoryProposalCard
            key={memoryResetKey}
            proposal={memoryProposal}
            status={proposalStatus}
            live
            result={
              memoryState === 'saved'
                ? {status: 'ok' as const, summary: 'Remembered'}
                : undefined
            }
            onAnswer={async (approved, revised) => {
              if (
                approved &&
                revised &&
                revised.domain === 'memory' &&
                revised.change.kind === 'add' &&
                revised.change.fields.text
              ) {
                setMemoryText(revised.change.fields.text);
              }

              setMemoryState(approved ? 'saved' : 'dismissed');
            }}
          />

          {memoryState !== 'pending' && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => {
                  setMemoryText(
                    'Keep weekly updates short and avoid meetings before 10:30 AM.',
                  );

                  setMemoryState('pending');
                  setMemoryResetKey(k => k + 1);
                }}
                className="text-[11.5px] text-muted-soft hover:text-ink hover:underline"
              >
                Reset demo
              </button>
            </div>
          )}
        </div>
      );
    }

    case 'mods': {
      const mode = subTab || 'sidebar';

      if (mode === 'sidebar') {
        const issues = [
          {
            id: 'ENG-418',
            title: 'Fix checkout retry idempotency',
            tag: 'Bug',
          },
          {
            id: 'ENG-422',
            title: 'Refresh onboarding welcome copy',
            tag: 'Design',
          },
          {
            id: 'ENG-431',
            title: 'Send weekly Slack insights digest',
            tag: 'Feature',
          },
        ];

        const doneCount = issues.filter(i => linearDone[i.id]).length;

        return (
          <div className="flex h-full flex-col justify-center gap-3.5 px-6 py-5 animate-in fade-in duration-150">
            <UserBubble>
              Add a <AppMention icon={siLinear} label="Linear" /> sprint panel
              to my right sidebar so I can track and launch issues
            </UserBubble>

            <div className="grid grid-cols-[1fr_230px] gap-3">
              {/* Quiet thread context on the left */}
              <div className="flex flex-col justify-between rounded-[14px] border border-hairline-soft bg-surface/60 p-3.5">
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-muted-soft">
                    Active thread
                  </div>
                  <div className="text-[12.5px] leading-relaxed text-prose">
                    {startedIssue ? (
                      <>
                        Started working on{' '}
                        <span className="font-mono text-[12px] font-medium text-ink">
                          {startedIssue}
                        </span>{' '}
                        from your Linear sidebar mod.
                      </>
                    ) : (
                      'Your conversation stays on the left while your custom Linear panel stays live beside it.'
                    )}
                  </div>
                </div>
                <div className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-soft">
                  <BlocksIcon className="size-3" />
                  <span>Mod slot: Right sidebar</span>
                </div>
              </div>

              {/* Custom Linear sidebar panel mod */}
              <div className="overflow-hidden rounded-[14px] border border-hairline bg-surface-card">
                <div className="flex items-center justify-between border-b border-hairline-soft px-3 py-2">
                  <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-ink">
                    <BrandGlyph
                      icon={siLinear}
                      className="size-3 text-muted-ink"
                    />
                    My Sprint
                  </span>
                  <span className="text-[10.5px] tabular-nums text-muted-soft">
                    {doneCount}/{issues.length} done
                  </span>
                </div>
                <div className="divide-y divide-hairline-soft">
                  {issues.map(issue => {
                    const done = Boolean(linearDone[issue.id]);

                    return (
                      <div
                        key={issue.id}
                        className="flex flex-col gap-1 px-3 py-2 text-[11.5px]"
                      >
                        <button
                          type="button"
                          aria-pressed={done}
                          onClick={() =>
                            setLinearDone(prev => ({
                              ...prev,
                              [issue.id]: !prev[issue.id],
                            }))
                          }
                          className="flex w-full items-start gap-2 text-left"
                        >
                          <span
                            className={cn(
                              'mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                              done
                                ? 'border-ink bg-ink text-canvas'
                                : 'border-hairline bg-surface text-transparent',
                            )}
                          >
                            <CheckIcon className="size-2.5 stroke-[2.5]" />
                          </span>
                          <span
                            className={cn(
                              'min-w-0 flex-1 leading-snug',
                              done
                                ? 'text-muted-soft line-through'
                                : 'text-ink',
                            )}
                          >
                            {issue.title}
                          </span>
                        </button>
                        <div className="flex items-center justify-between pl-5.5 text-[10.5px]">
                          <span className="font-mono text-muted-soft">
                            {issue.id} · {issue.tag}
                          </span>
                          {!done && (
                            <button
                              type="button"
                              onClick={() => setStartedIssue(issue.id)}
                              className="text-attention-ink hover:underline"
                            >
                              {startedIssue === issue.id
                                ? 'Opened'
                                : 'Start thread'}
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        );
      }

      if (mode === 'rail') {
        return (
          <div className="flex h-full flex-col justify-center gap-3.5 px-6 py-5 animate-in fade-in duration-150">
            <UserBubble>
              Add a Weekly Hub page to the left rail combining{' '}
              <AppMention icon={siGooglecalendar} label="Calendar" /> and{' '}
              <AppMention icon={siLinear} label="Linear" />
            </UserBubble>

            <div className="grid grid-cols-[56px_minmax(0,1fr)] overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
              {/* Left icon rail showing custom mod item */}
              <div className="flex flex-col items-center gap-2 border-r border-hairline-soft bg-surface py-3">
                <button
                  type="button"
                  onClick={() => setActiveRailMod('threads')}
                  title="Threads"
                  className={cn(
                    'flex size-8 items-center justify-center rounded-lg border transition-colors',
                    activeRailMod === 'threads'
                      ? 'border-hairline bg-selected text-ink'
                      : 'border-transparent text-muted-soft hover:text-ink',
                  )}
                >
                  <MessageSquareIcon className="size-4" />
                </button>
                <div className="h-px w-5 bg-hairline-soft" />
                <button
                  type="button"
                  onClick={() => setActiveRailMod('hub')}
                  title="Weekly Hub (Custom mod)"
                  className={cn(
                    'relative flex size-8 items-center justify-center rounded-lg border transition-colors',
                    activeRailMod === 'hub'
                      ? 'border-attention-ink/40 bg-attention-ink/15 text-attention-ink'
                      : 'border-transparent text-muted-soft hover:text-ink',
                  )}
                >
                  <BlocksIcon className="size-4" />
                  <span className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-attention-ink" />
                </button>
                <span className="text-[9px] font-medium text-muted-soft">
                  Mod
                </span>
              </div>

              {/* Rail page body */}
              {activeRailMod === 'hub' ? (
                <div className="space-y-3 p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="text-[13px] font-medium text-ink">
                        Weekly Hub
                      </div>
                      <div className="text-[11px] text-muted-soft">
                        Custom rail page · Calendar + Linear
                      </div>
                    </div>
                    <span className="rounded-full border border-hairline-soft bg-surface px-2 py-0.5 text-[10.5px] text-muted-ink">
                      Rail mod
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="rounded-[10px] border border-hairline-soft bg-surface p-2.5">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-ink">
                        <BrandGlyph
                          icon={siGooglecalendar}
                          className="size-3 text-muted-ink"
                        />
                        Today
                      </div>
                      <div className="space-y-1.5 text-[11px] text-muted-ink">
                        <div className="truncate">10:30 · Design review</div>
                        <div className="truncate">
                          14:00 · Q4 launch sign-off
                        </div>
                      </div>
                    </div>

                    <div className="rounded-[10px] border border-hairline-soft bg-surface p-2.5">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-ink">
                        <BrandGlyph
                          icon={siLinear}
                          className="size-3 text-muted-ink"
                        />
                        Priority tasks
                      </div>
                      <div className="space-y-1.5 text-[11px] text-muted-ink">
                        <div className="truncate">ENG-418 · Checkout retry</div>
                        <div className="truncate">
                          ENG-422 · Onboarding copy
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-1.5 p-6 text-center">
                  <div className="text-[12.5px] font-medium text-ink">
                    Back in Threads
                  </div>
                  <p className="text-[11.5px] text-muted-soft">
                    Click the highlighted Mod icon on the left rail to jump back
                    into your Weekly Hub anytime.
                  </p>
                </div>
              )}
            </div>
          </div>
        );
      }

      // Default / 'topbar': Top bar status badge + Cmd+K shortcut + interactive checklist
      const checklistItems = [
        {id: 'tests', label: 'Customer announcement drafted'},
        {id: 'migrations', label: 'Pricing page updated'},
        {id: 'notes', label: 'Share launch note with the team'},
      ];

      const completedChecks = checklistItems.filter(
        item => deployChecks[item.id],
      ).length;

      const allDone = completedChecks === checklistItems.length;

      return (
        <div className="flex h-full flex-col justify-center gap-3.5 px-6 py-5 animate-in fade-in duration-150">
          <UserBubble>
            Add a Launch Tracker badge in the top bar and a quick command
            palette checklist
          </UserBubble>

          <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
            <div className="flex items-center justify-between gap-3 border-b border-hairline-soft px-4 py-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-lg border border-hairline-soft bg-surface text-ink">
                  <BlocksIcon className="size-3.5" />
                </span>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-medium text-ink">
                    Launch Tracker
                  </div>
                  <div className="text-[11px] text-muted-soft">
                    Top bar pill · Cmd+K shortcut
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-[11px] text-muted-soft">
                  {modEnabled ? 'On' : 'Off'}
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={modEnabled}
                  aria-label="Toggle Launch Tracker mod"
                  onClick={() => setModEnabled(v => !v)}
                  className={cn(
                    'relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border p-[2px] transition-colors',
                    modEnabled
                      ? 'border-transparent bg-attention-ink'
                      : 'border-hairline bg-surface',
                  )}
                >
                  <span
                    className={cn(
                      'block size-[12px] rounded-full transition-transform',
                      modEnabled
                        ? 'translate-x-[14px] bg-on-attention'
                        : 'translate-x-0 bg-muted-ink',
                    )}
                  />
                </button>
              </div>
            </div>

            <div
              className={cn(
                'space-y-2.5 p-3.5 transition-opacity duration-150',
                !modEnabled && 'pointer-events-none opacity-40',
              )}
            >
              <div className="flex items-center justify-between rounded-[10px] border border-hairline-soft bg-surface px-3 py-2 text-[11.5px]">
                <span className="text-muted-soft">Top bar badge</span>
                <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline-soft bg-surface-card px-2.5 py-0.5 font-medium text-ink">
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      allDone ? 'bg-success-ink' : 'bg-attention-ink',
                    )}
                  />
                  {allDone
                    ? 'Ready to launch · 3/3'
                    : `Launch · ${completedChecks}/${checklistItems.length} ready`}
                </span>
              </div>

              <div className="overflow-hidden rounded-[10px] border border-hairline-soft bg-surface">
                <div className="flex items-center justify-between border-b border-hairline-soft px-3 py-2 text-[11.5px]">
                  <span className="font-medium text-ink">Launch checklist</span>
                  <span className="font-mono text-[10.5px] text-muted-soft">
                    Command palette · Launch check
                  </span>
                </div>
                <div className="divide-y divide-hairline-soft">
                  {checklistItems.map(item => {
                    const checked = Boolean(deployChecks[item.id]);

                    return (
                      <button
                        key={item.id}
                        type="button"
                        aria-pressed={checked}
                        onClick={() =>
                          setDeployChecks(prev => ({
                            ...prev,
                            [item.id]: !prev[item.id],
                          }))
                        }
                        className="flex w-full items-center gap-2.5 px-3 py-2 text-left text-[12px] hover:bg-floor-hover"
                      >
                        <span
                          className={cn(
                            'flex size-3.5 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
                            checked
                              ? 'border-ink bg-ink text-canvas'
                              : 'border-hairline bg-surface-card text-transparent',
                          )}
                        >
                          <CheckIcon className="size-2.5 stroke-[2.5]" />
                        </span>
                        <span
                          className={cn(
                            'min-w-0 flex-1 truncate',
                            checked
                              ? 'text-muted-soft line-through'
                              : 'text-ink',
                          )}
                        >
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </div>
      );
    }

    case 'apps':
      return (
        <div className="flex h-full flex-col justify-center gap-4 px-6 py-5 animate-in fade-in duration-150">
          <UserBubble>
            Check <AppMention icon={siGmail} label="Gmail" /> for Q4 launch
            notes, update <AppMention icon={siNotion} label="Notion" /> and hold
            30m on <AppMention icon={siGooglecalendar} label="Calendar" />
          </UserBubble>

          <RunCard
            icon={<PlugIcon size={14} />}
            label="3 connected apps"
            progress="done · 1.8s"
            className="w-full"
          >
            <div className="divide-y divide-hairline-soft">
              {[
                {
                  icon: siGmail,
                  app: 'Gmail',
                  action: 'Found "Q4 Launch Milestones" (4 messages)',
                },
                {
                  icon: siNotion,
                  app: 'Notion',
                  action: 'Updated Team Hub → Q4 Launch Checklist',
                },
                {
                  icon: siGooglecalendar,
                  app: 'Calendar',
                  action: 'Booked Thu 2:00 PM · Launch sign-off',
                },
              ].map(row => (
                <div
                  key={row.app}
                  className="flex items-center gap-2.5 px-3.5 py-2.5 text-[12px]"
                >
                  <BrandGlyph
                    icon={row.icon}
                    className="size-3.5 text-muted-ink"
                  />
                  <span className="w-15 shrink-0 font-medium text-ink">
                    {row.app}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-muted-ink">
                    {row.action}
                  </span>
                  <CheckIcon className="size-3.5 shrink-0 text-muted-soft" />
                </div>
              ))}
            </div>
          </RunCard>

          <div className="flex flex-wrap items-center gap-1.5 px-1 text-[11.5px] text-muted-soft">
            <span>Also connects:</span>
            {[
              {name: 'Linear', icon: siLinear},
              {name: 'Drive', icon: siGoogledrive},
              {name: 'Figma', icon: siFigma},
            ].map(a => (
              <span
                key={a.name}
                className="inline-flex items-center gap-1 rounded-md border border-hairline-soft bg-surface px-2 py-0.5 text-muted-ink"
              >
                <BrandGlyph icon={a.icon} className="size-2.5" />
                {a.name}
              </span>
            ))}
          </div>
        </div>
      );

    case 'prototypes': {
      const mode = subTab || 'prototypes';

      if (mode === 'views') {
        return (
          <div className="flex h-full flex-col justify-center gap-3 px-6 py-4 animate-in fade-in duration-150">
            <UserBubble>
              How are MRR and support response times trending?
            </UserBubble>
            <ViewCard callId="showcase-view" input={SAMPLE_VIEW_INPUT} />
          </div>
        );
      }

      if (mode === 'diagrams') {
        return (
          <div className="flex h-full flex-col justify-center gap-3 px-6 py-5 animate-in fade-in duration-150">
            <UserBubble>
              Map how checkout flows through auth, billing, and webhooks
            </UserBubble>

            <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
              <div className="flex h-[196px] items-center justify-center bg-canvas px-3">
                <svg
                  viewBox="0 0 540 185"
                  className="h-full w-full"
                  role="img"
                  aria-label="Checkout request flow diagram"
                >
                  <defs>
                    <marker
                      id="clean-mermaid-arrow"
                      viewBox="0 0 10 10"
                      refX="8"
                      refY="5"
                      markerWidth="6"
                      markerHeight="6"
                      orient="auto-start-reverse"
                    >
                      <path
                        d="M 1 2 L 9 5 L 1 8 z"
                        fill="currentColor"
                        className="text-muted-soft"
                      />
                    </marker>
                  </defs>
                  <path
                    d="M 114 91 L 144 91"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="text-muted-soft"
                    markerEnd="url(#clean-mermaid-arrow)"
                  />
                  <path
                    d="M 244 91 L 274 91"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="text-muted-soft"
                    markerEnd="url(#clean-mermaid-arrow)"
                  />
                  <path
                    d="M 378 80 C 396 80, 396 43, 414 43"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="text-muted-soft"
                    markerEnd="url(#clean-mermaid-arrow)"
                  />
                  <path
                    d="M 470 66 L 470 116"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeDasharray="4 3"
                    className="text-muted-soft"
                    markerEnd="url(#clean-mermaid-arrow)"
                  />
                  <path
                    d="M 416 141 C 396 141, 396 102, 380 102"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    className="text-muted-soft"
                    markerEnd="url(#clean-mermaid-arrow)"
                  />
                  {(
                    Object.entries(DIAGRAM_NODES) as [
                      DiagramNodeId,
                      (typeof DIAGRAM_NODES)[DiagramNodeId],
                    ][]
                  ).map(([nid, node]) => {
                    const selected = activeDiagramNode === nid;

                    return (
                      <g
                        key={nid}
                        onClick={() => setActiveDiagramNode(nid)}
                        className="cursor-pointer"
                      >
                        <rect
                          x={node.x}
                          y={node.y}
                          width={node.w}
                          height={46}
                          rx={10}
                          className={cn(
                            'transition-colors',
                            selected ? 'fill-selected' : 'fill-surface',
                          )}
                          stroke={
                            selected ? node.accent : 'var(--color-hairline)'
                          }
                          strokeWidth={selected ? 1.75 : 1}
                        />
                        <circle
                          cx={node.x + 12}
                          cy={node.y + 17}
                          r={3}
                          fill={node.accent}
                        />
                        <text
                          x={node.x + 21}
                          y={node.y + 20.5}
                          className="fill-ink text-[11px] font-medium"
                        >
                          {node.label}
                        </text>
                        <text
                          x={node.x + 12}
                          y={node.y + 36}
                          className="fill-muted-soft font-mono text-[9.5px]"
                        >
                          {node.sub}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-hairline-soft bg-surface px-4 py-2 text-[11.5px]">
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="size-2 shrink-0 rounded-full"
                    style={{
                      backgroundColor: DIAGRAM_NODES[activeDiagramNode].accent,
                    }}
                  />
                  <span className="font-medium text-ink">
                    {DIAGRAM_NODES[activeDiagramNode].label}
                  </span>
                  <span className="truncate text-muted-ink">
                    {DIAGRAM_NODES[activeDiagramNode].detail}
                  </span>
                </div>
                <span className="shrink-0 text-[10.5px] text-muted-soft">
                  Click any node
                </span>
              </div>
            </div>
          </div>
        );
      }

      // Default: Real n8n Werk ArtifactCard prototype feature
      const proPrice = billingYearly ? 19 : 24;
      const seatRate = billingYearly ? 14 : 18;
      const totalSeatsPrice = teamSeats * seatRate;

      const renderOptionAPreview = (compact: boolean) => (
        <div
          className={cn(
            'flex h-full w-full flex-col justify-between bg-[radial-gradient(ellipse_at_top_right,rgba(129,140,248,0.18),transparent_60%),var(--color-canvas)]',
            compact ? 'p-2.5' : 'p-4',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <span
              className={cn(
                'font-semibold tracking-tight text-ink',
                compact ? 'text-[9.5px]' : 'text-[12.5px]',
              )}
            >
              Choose your plan
            </span>
            {compact ? (
              <span className="rounded-full bg-brand/15 px-1.5 py-0.5 text-[7.5px] font-medium text-brand-ink">
                Save 20%
              </span>
            ) : (
              <div className="inline-flex items-center rounded-full border border-hairline-soft bg-surface p-0.5 text-[10.5px]">
                <button
                  type="button"
                  onClick={() => setBillingYearly(false)}
                  className={cn(
                    'rounded-full px-2 py-0.5 transition-colors',
                    !billingYearly
                      ? 'bg-surface-strong font-medium text-ink'
                      : 'text-muted-soft hover:text-ink',
                  )}
                >
                  Monthly
                </button>
                <button
                  type="button"
                  onClick={() => setBillingYearly(true)}
                  className={cn(
                    'rounded-full px-2 py-0.5 transition-colors',
                    billingYearly
                      ? 'bg-surface-strong font-medium text-ink'
                      : 'text-muted-soft hover:text-ink',
                  )}
                >
                  Yearly · -20%
                </button>
              </div>
            )}
          </div>

          <div
            className={cn(
              'grid grid-cols-2',
              compact ? 'mt-2 gap-1.5' : 'mt-3 gap-3',
            )}
          >
            <div
              className={cn(
                'flex flex-col justify-between rounded-[10px] border border-hairline-soft bg-surface',
                compact ? 'p-2' : 'p-3',
              )}
            >
              <div>
                <div
                  className={cn(
                    'font-medium text-muted-ink',
                    compact ? 'text-[8px]' : 'text-[11px]',
                  )}
                >
                  Starter
                </div>
                <div
                  className={cn(
                    'mt-0.5 font-semibold tabular-nums text-ink',
                    compact ? 'text-[12px]' : 'text-[18px]',
                  )}
                >
                  $0
                  <span
                    className={cn(
                      'font-normal text-muted-soft',
                      compact ? 'text-[7.5px]' : 'text-[10.5px]',
                    )}
                  >
                    /mo
                  </span>
                </div>
                <div
                  className={cn(
                    'mt-1.5 space-y-1 text-muted-ink',
                    compact ? 'text-[7.5px]' : 'text-[10.5px]',
                  )}
                >
                  <div className="flex items-center gap-1">
                    <CheckIcon
                      className={
                        compact
                          ? 'size-2 text-muted-soft'
                          : 'size-3 text-muted-soft'
                      }
                    />
                    <span>3 workspaces</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <CheckIcon
                      className={
                        compact
                          ? 'size-2 text-muted-soft'
                          : 'size-3 text-muted-soft'
                      }
                    />
                    <span>Community support</span>
                  </div>
                </div>
              </div>
              <div
                className={cn(
                  'mt-2 rounded-[6px] border border-hairline-soft bg-surface-card text-center font-medium text-muted-ink',
                  compact ? 'py-0.5 text-[7.5px]' : 'py-1.5 text-[11px]',
                )}
              >
                Current plan
              </div>
            </div>

            <div
              className={cn(
                'flex flex-col justify-between rounded-[10px] border border-brand/50 bg-[linear-gradient(180deg,rgba(129,140,248,0.14)_0%,rgba(129,140,248,0.03)_100%)] shadow-[0_0_0_1px_rgba(129,140,248,0.15)]',
                compact ? 'p-2' : 'p-3',
              )}
            >
              <div>
                <div className="flex items-center justify-between gap-1">
                  <span
                    className={cn(
                      'font-semibold text-ink',
                      compact ? 'text-[8px]' : 'text-[11px]',
                    )}
                  >
                    Pro
                  </span>
                  <span
                    className={cn(
                      'rounded-full bg-brand/15 font-medium text-brand-ink',
                      compact
                        ? 'px-1 py-px text-[6.5px]'
                        : 'px-1.5 py-0.5 text-[9.5px]',
                    )}
                  >
                    Popular
                  </span>
                </div>
                <div
                  className={cn(
                    'mt-0.5 font-semibold tabular-nums text-ink',
                    compact ? 'text-[12px]' : 'text-[18px]',
                  )}
                >
                  ${proPrice}
                  <span
                    className={cn(
                      'font-normal text-muted-soft',
                      compact ? 'text-[7.5px]' : 'text-[10.5px]',
                    )}
                  >
                    /mo
                  </span>
                </div>
                <div
                  className={cn(
                    'mt-1.5 space-y-1 text-ink/90',
                    compact ? 'text-[7.5px]' : 'text-[10.5px]',
                  )}
                >
                  <div className="flex items-center gap-1">
                    <CheckIcon
                      className={
                        compact
                          ? 'size-2 text-brand-ink'
                          : 'size-3 text-brand-ink'
                      }
                    />
                    <span>Unlimited bots</span>
                  </div>
                  <div className="flex items-center gap-1">
                    <CheckIcon
                      className={
                        compact
                          ? 'size-2 text-brand-ink'
                          : 'size-3 text-brand-ink'
                      }
                    />
                    <span>Priority sync</span>
                  </div>
                </div>
              </div>
              <div
                className={cn(
                  'mt-2 rounded-[6px] bg-brand text-center font-medium text-white',
                  compact ? 'py-0.5 text-[7.5px]' : 'py-1.5 text-[11px]',
                )}
              >
                Upgrade to Pro
              </div>
            </div>
          </div>
        </div>
      );

      const renderOptionBPreview = (compact: boolean) => (
        <div
          className={cn(
            'flex h-full w-full flex-col justify-between bg-[radial-gradient(ellipse_at_bottom_left,rgba(52,211,153,0.16),transparent_60%),var(--color-canvas)]',
            compact ? 'p-2.5' : 'p-4',
          )}
        >
          <div className="flex items-center justify-between gap-2">
            <div>
              <div
                className={cn(
                  'font-semibold tracking-tight text-ink',
                  compact ? 'text-[9.5px]' : 'text-[12.5px]',
                )}
              >
                Team plan calculator
              </div>
              {!compact && (
                <div className="text-[10.5px] text-muted-soft">
                  Pay only for active seats. Change anytime.
                </div>
              )}
            </div>
            <span
              className={cn(
                'rounded-full bg-success-ink/15 font-medium text-success-ink',
                compact
                  ? 'px-1.5 py-0.5 text-[7.5px]'
                  : 'px-2 py-0.5 text-[10px]',
              )}
            >
              14-day trial
            </span>
          </div>

          <div
            className={cn(
              'rounded-[10px] border border-hairline-soft bg-surface',
              compact ? 'mt-2 p-2' : 'mt-3 p-3.5',
            )}
          >
            <div className="flex items-baseline justify-between">
              <span
                className={cn(
                  'text-muted-ink',
                  compact ? 'text-[8px]' : 'text-[11px]',
                )}
              >
                Team size
              </span>
              <span
                className={cn(
                  'font-semibold tabular-nums text-ink',
                  compact ? 'text-[9px]' : 'text-[12px]',
                )}
              >
                {teamSeats} seats
              </span>
            </div>

            {compact ? (
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-strong">
                <div
                  className="h-full rounded-full bg-success-ink"
                  style={{width: `${Math.min(100, (teamSeats / 20) * 100)}%`}}
                />
              </div>
            ) : (
              <input
                type="range"
                min={2}
                max={20}
                value={teamSeats}
                onChange={e => setTeamSeats(Number(e.target.value))}
                aria-label="Team seats"
                className="mt-2 h-1.5 w-full cursor-pointer accent-success-ink"
              />
            )}

            <div
              className={cn(
                'flex items-center justify-between border-t border-hairline-soft',
                compact ? 'mt-2 pt-1.5' : 'mt-3 pt-2.5',
              )}
            >
              <div>
                <div
                  className={cn(
                    'font-semibold tabular-nums text-ink',
                    compact ? 'text-[12px]' : 'text-[18px]',
                  )}
                >
                  ${totalSeatsPrice}
                  <span
                    className={cn(
                      'font-normal text-muted-soft',
                      compact ? 'text-[7.5px]' : 'text-[10.5px]',
                    )}
                  >
                    /mo
                  </span>
                </div>
                {!compact && (
                  <div className="text-[10px] text-muted-soft">
                    ${seatRate} per seat · billed{' '}
                    {billingYearly ? 'yearly' : 'monthly'}
                  </div>
                )}
              </div>
              <div
                className={cn(
                  'rounded-[7px] bg-success-ink font-medium text-canvas',
                  compact
                    ? 'px-2 py-1 text-[7.5px]'
                    : 'px-3 py-1.5 text-[11px]',
                )}
              >
                Start free trial
              </div>
            </div>
          </div>
        </div>
      );

      return (
        <div className="flex h-full flex-col justify-center gap-3 px-6 py-4 animate-in fade-in duration-150">
          <UserBubble>
            Redesign our pricing page and show me two options to compare
          </UserBubble>

          {/* Real n8n Werk ArtifactCard */}
          <div className="w-full overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
            <div className="flex items-center gap-2 px-3.5 pt-2.5 pb-2">
              <AppWindowIcon className="size-3.5 shrink-0 text-muted-ink" />
              <span className="min-w-0 truncate text-[12.5px] font-medium text-ink">
                Pricing page redesign
              </span>
              <span className="shrink-0 rounded-full border border-hairline-soft px-1.5 text-[10.5px] leading-5 text-muted-ink">
                Page
              </span>
              <span className="shrink-0 rounded-full bg-surface px-1.5 text-[10.5px] leading-5 text-muted-ink">
                v2
              </span>
              <span className="flex-1" />
              {expandedProto && (
                <button
                  type="button"
                  onClick={() => setExpandedProto(null)}
                  className="rounded-full border border-hairline-soft bg-surface px-2 py-0.5 text-[10.5px] text-muted-ink hover:text-ink"
                >
                  All options
                </button>
              )}
              <button
                type="button"
                aria-label={expandedProto ? 'Collapse preview' : 'Open preview'}
                onClick={() => setExpandedProto(prev => (prev ? null : 'a'))}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-ink hover:bg-floor-hover hover:text-ink"
              >
                <Maximize2Icon className="size-3" />
              </button>
            </div>

            {expandedProto ? (
              <div className="px-2.5 pb-2.5">
                <div className="overflow-hidden rounded-[10px] border border-hairline-soft">
                  {expandedProto === 'a'
                    ? renderOptionAPreview(false)
                    : renderOptionBPreview(false)}
                </div>
                <div className="mt-2 flex items-center justify-between gap-2 px-0.5">
                  <div className="inline-flex items-center gap-1 rounded-full border border-hairline-soft bg-surface p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setExpandedProto('a')}
                      className={cn(
                        'rounded-full px-2.5 py-0.5 transition-colors',
                        expandedProto === 'a'
                          ? 'bg-surface-strong font-medium text-ink'
                          : 'text-muted-soft hover:text-ink',
                      )}
                    >
                      Option A: Spotlight
                    </button>
                    <button
                      type="button"
                      onClick={() => setExpandedProto('b')}
                      className={cn(
                        'rounded-full px-2.5 py-0.5 transition-colors',
                        expandedProto === 'b'
                          ? 'bg-surface-strong font-medium text-ink'
                          : 'text-muted-soft hover:text-ink',
                      )}
                    >
                      Option B: Calculator
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setChosenProto(expandedProto)}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                      chosenProto === expandedProto
                        ? 'border-success-ink/30 bg-success-ink/15 text-success-ink'
                        : 'border-hairline-soft bg-surface text-ink hover:bg-floor-hover',
                    )}
                  >
                    {chosenProto === expandedProto ? (
                      <>
                        <CheckIcon className="size-3" />
                        Chosen
                      </>
                    ) : (
                      'Choose'
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5 px-2.5 pb-2.5">
                {(
                  [
                    {id: 'a', label: 'Option A: Spotlight'},
                    {id: 'b', label: 'Option B: Calculator'},
                  ] as const
                ).map(opt => {
                  const isChosen = chosenProto === opt.id;

                  return (
                    <div
                      key={opt.id}
                      className="group/page flex min-w-0 flex-col gap-1.5"
                    >
                      <button
                        type="button"
                        aria-label={`Open ${opt.label}`}
                        onClick={() => setExpandedProto(opt.id)}
                        className={cn(
                          'block h-[142px] w-full cursor-zoom-in overflow-hidden rounded-[8px] border text-left transition-all hover:shadow-(--shadow-md)',
                          isChosen
                            ? 'border-success-ink/50 ring-1 ring-success-ink/30'
                            : 'border-hairline-soft hover:border-hairline',
                        )}
                      >
                        {opt.id === 'a'
                          ? renderOptionAPreview(true)
                          : renderOptionBPreview(true)}
                      </button>
                      <div className="flex h-5 items-center gap-1 px-0.5">
                        <span className="min-w-0 flex-1 truncate text-[11px] text-muted-ink">
                          {opt.label}
                        </span>
                        <button
                          type="button"
                          onClick={() => setChosenProto(opt.id)}
                          className={cn(
                            'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 text-[10.5px] leading-5 transition-colors',
                            isChosen
                              ? 'border-success-ink/30 bg-success-ink/15 font-medium text-success-ink'
                              : 'border-hairline-soft bg-surface text-ink hover:bg-floor-hover',
                          )}
                        >
                          {isChosen ? (
                            <>
                              <CheckIcon className="size-2.5" />
                              Chosen
                            </>
                          ) : (
                            'Choose'
                          )}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      );
    }

    case 'browser': {
      const mode = subTab || 'browser';

      if (mode === 'terminal') {
        return (
          <div className="flex h-full flex-col justify-center gap-3 px-6 py-5 animate-in fade-in duration-150">
            <div className="overflow-hidden rounded-[14px] border border-hairline bg-code-bg">
              <div className="flex items-center justify-between border-b border-hairline-soft bg-surface px-3.5 py-2">
                <div className="flex items-center gap-1">
                  {(
                    [
                      {id: 'tests', label: 'tests'},
                      {id: 'server', label: 'dev server'},
                    ] as const
                  ).map(tab => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setTerminalTab(tab.id)}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 font-mono text-[11.5px] transition-colors',
                        terminalTab === tab.id
                          ? 'bg-selected font-medium text-ink'
                          : 'text-muted-soft hover:text-ink',
                      )}
                    >
                      <TerminalIcon className="size-3" />
                      {tab.label}
                    </button>
                  ))}
                </div>
                <span className="font-mono text-[11px] text-muted-soft">
                  ~/checkout-app · fix/retry-key
                </span>
              </div>

              {terminalTab === 'tests' ? (
                <div className="space-y-1.5 px-4 py-4 font-mono text-[12px] leading-relaxed">
                  <div className="text-muted-ink">
                    <span className="text-muted-soft">$</span> pnpm test
                    checkout
                  </div>
                  <div className="pt-1 text-success-ink">
                    ✓ reuses idempotency key across retries{' '}
                    <span className="text-muted-soft">(18ms)</span>
                  </div>
                  <div className="text-success-ink">
                    ✓ stops after 3 failed 5xx attempts{' '}
                    <span className="text-muted-soft">(12ms)</span>
                  </div>
                  <div className="text-success-ink">
                    ✓ logs retry attempt metadata{' '}
                    <span className="text-muted-soft">(9ms)</span>
                  </div>
                  <div className="pt-2 text-ink">
                    Test Files{' '}
                    <span className="text-success-ink">2 passed</span> · Tests{' '}
                    <span className="text-success-ink">14 passed</span>{' '}
                    <span className="text-muted-soft">(0.8s)</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5 px-4 py-4 font-mono text-[12px] leading-relaxed">
                  <div className="text-muted-ink">
                    <span className="text-muted-soft">$</span> pnpm dev
                  </div>
                  <div className="pt-1 text-ink">
                    VITE v6.2.0{' '}
                    <span className="text-muted-soft">ready in 210 ms</span>
                  </div>
                  <div className="text-muted-ink">
                    ➜ Local:{' '}
                    <span className="text-ink">http://localhost:5173/</span>
                  </div>
                  <div className="pt-1 text-muted-soft">
                    [hmr] updated src/checkout-client.ts
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      }

      if (mode === 'review') {
        return (
          <div className="flex h-full flex-col justify-center gap-3 px-6 py-5 animate-in fade-in duration-150">
            <div className="overflow-hidden rounded-[14px] border border-hairline bg-code-bg">
              <div className="flex h-10 items-center justify-between border-b border-hairline bg-surface px-4">
                <div className="flex items-center gap-2 font-mono text-[12px] font-medium text-ink">
                  <FileCode2Icon className="size-3.5 text-muted-ink" />
                  <span>src/checkout-client.ts</span>
                </div>
                <div className="flex items-center gap-2 font-mono text-[11.5px]">
                  <span className="text-success-ink">+24</span>
                  <span className="text-error-ink">-9</span>
                </div>
              </div>

              <div className="font-mono text-[11.5px] leading-[1.75]">
                <div className="flex items-center gap-3 bg-error-soft px-4 py-1 text-muted-ink">
                  <span className="w-4 text-right text-[10px] opacity-60">
                    41
                  </span>
                  <span className="truncate">
                    <span className="text-error-ink">-</span> const key =
                    createIdempotencyKey();
                  </span>
                </div>
                <div className="flex items-center gap-3 bg-success-ink/12 px-4 py-1 text-ink">
                  <span className="w-4 text-right text-[10px] opacity-70">
                    42
                  </span>
                  <span className="min-w-0 flex-1 truncate">
                    <span className="text-success-ink">+</span> const key =
                    cart.retryKey ?? createIdempotencyKey(cart.id);
                  </span>
                  <span className="rounded-full border border-hairline bg-surface px-1.5 font-sans text-[10px]">
                    #1
                  </span>
                </div>
                <div className="flex items-center gap-3 px-4 py-1 text-muted-soft">
                  <span className="w-4 text-right text-[10px] opacity-60">
                    43
                  </span>
                  <span className="truncate">
                    &nbsp; return stripe.charges.create(&#123;cart, key&#125;);
                  </span>
                </div>
              </div>

              <div className="border-t border-hairline-soft bg-surface p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-ink">
                      <MessageCircleIcon className="size-3.5 text-muted-ink" />
                      <span>Pinned annotation on line 42</span>
                    </div>
                    <p className="text-[12.5px] text-prose">
                      “Also log the retry count so we can track it in Datadog.”
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant={annotationSent ? 'outline' : 'default'}
                    onClick={() => setAnnotationSent(s => !s)}
                    className={cn(
                      'h-7 shrink-0 px-3 text-[11.5px]',
                      annotationSent && 'text-success-ink',
                    )}
                  >
                    {annotationSent ? 'Sent to thread' : 'Send to thread'}
                  </Button>
                </div>
              </div>
            </div>
          </div>
        );
      }

      // Default: Real Browser surface
      return (
        <div className="flex h-full flex-col justify-center gap-3 px-6 py-5 animate-in fade-in duration-150">
          <div className="overflow-hidden rounded-[14px] border border-hairline bg-surface">
            <div className="flex items-center gap-2 border-b border-hairline-soft bg-surface-soft px-3.5 py-2">
              <div className="flex items-center gap-1 text-muted-soft">
                <ArrowLeftIcon className="size-3.5" />
                <ArrowRightIcon className="size-3.5 opacity-40" />
                <RotateCwIcon className="ml-0.5 size-3" />
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-full border border-hairline-soft bg-surface px-3 py-1 text-[11.5px] text-muted-ink">
                <LockIcon className="size-3 shrink-0 text-muted-soft" />
                <span className="truncate">
                  billing.acme-cloud.io/invoices?quarter=Q4
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  setBrowserMode(m => (m === 'agent' ? 'takeover' : 'agent'))
                }
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors',
                  browserMode === 'takeover'
                    ? 'border-ink bg-ink text-canvas'
                    : 'border-hairline-soft bg-surface text-ink hover:border-hairline-strong',
                )}
              >
                <HandIcon className="size-3" />
                {browserMode === 'agent' ? 'Take over' : 'Hand back'}
              </button>
            </div>

            <div className="space-y-2.5 bg-canvas p-4">
              <div className="flex items-center justify-between">
                <div className="text-[13px] font-semibold text-ink">
                  Q4 Vendor Invoices
                </div>
                <span className="rounded-full border border-hairline-soft bg-surface px-2.5 py-0.5 text-[10.5px] text-muted-ink">
                  Persistent sign-in
                </span>
              </div>

              <div className="divide-y divide-hairline-soft overflow-hidden rounded-lg border border-hairline-soft">
                {[
                  {
                    id: 'INV-4092',
                    vendor: 'CloudScale Hosting',
                    due: 'Due Fri',
                    amount: '$4,280',
                  },
                  {
                    id: 'INV-4089',
                    vendor: 'Figma Organization',
                    due: 'Paid',
                    amount: '$1,440',
                  },
                  {
                    id: 'INV-4084',
                    vendor: 'Linear Workspace',
                    due: 'Paid',
                    amount: '$960',
                  },
                ].map(inv => (
                  <button
                    key={inv.id}
                    type="button"
                    onClick={() => setSelectedInvoice(inv.id)}
                    className={cn(
                      'flex w-full items-center gap-3 px-3.5 py-2 text-left text-[12px] transition-colors',
                      selectedInvoice === inv.id
                        ? 'bg-selected text-ink'
                        : 'bg-surface text-muted-ink hover:bg-floor-hover',
                    )}
                  >
                    <span className="font-mono text-[11px] text-muted-soft">
                      {inv.id}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium text-ink">
                      {inv.vendor}
                    </span>
                    <span className="text-[11px] text-muted-soft">
                      {inv.due}
                    </span>
                    <span className="font-medium tabular-nums text-ink">
                      {inv.amount}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2 border-t border-hairline-soft bg-surface px-4 py-2.5 text-[12px]">
              <CheckCircle2Icon className="size-3.5 shrink-0 text-success-ink" />
              <span className="truncate text-ink">
                {browserMode === 'agent'
                  ? `Extracted ${selectedInvoice} and matched it with your Q4 budget sheet`
                  : 'Paused while you interact with the page'}
              </span>
            </div>
          </div>
        </div>
      );
    }
  }
}
