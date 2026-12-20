import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BellIcon,
  BrainIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  HandIcon,
  LockIcon,
  MessageSquareIcon,
  MonitorIcon,
  PlugIcon,
  RotateCwIcon,
  SmartphoneIcon,
  SparklesIcon,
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

import {BotFace} from '@/features/bots/bot-face';
import {botColor} from '@/features/bots/bot-palette';
import {RunCard, RunMark} from '@/features/threads/started-card';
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

/**
 * Real `ViewCard` spec validated against `viewCatalog`.
 * Two distinct chart tabs: Revenue (line chart) first, Support (bar chart) second.
 */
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

function StageToggle({
  options,
  value,
  onChange,
}: {
  options: {value: string; label: string}[];
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="inline-flex items-center gap-0.5 rounded-lg border border-hairline-soft bg-surface p-0.5">
      {options.map(opt => (
        <button
          key={opt.value}
          type="button"
          onClick={() => onChange(opt.value)}
          className={cn(
            'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors',
            value === opt.value
              ? 'bg-ink text-canvas'
              : 'text-muted-ink hover:text-ink',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

interface NotificationItem {
  id: string;
  group: 'Mentions' | 'Updates';
  actor: string;
  title: string;
  detail: string;
  time: string;
  unread: boolean;
}

const INITIAL_NOTIFICATIONS: NotificationItem[] = [
  {
    id: 'n1',
    group: 'Mentions',
    actor: 'HL',
    title: 'Hannah mentioned you in #design-review',
    detail: 'Can we test the compact width before merging?',
    time: '2m',
    unread: true,
  },
  {
    id: 'n2',
    group: 'Mentions',
    actor: 'MR',
    title: 'Marcus requested your review on PR #418',
    detail: 'Refactor keyboard shortcuts for tab switcher',
    time: '18m',
    unread: true,
  },
  {
    id: 'n3',
    group: 'Updates',
    actor: 'CI',
    title: 'Nightly preview deployed to staging',
    detail: 'Build #892 · all 14 checks passed',
    time: '1h',
    unread: false,
  },
];

/** Realistic interactive stage for each feature, built with Loop's real card language. */
export function ShowcaseStage({id}: {id: FeatureId}) {
  const [botThreadMode, setBotThreadMode] = useState<'spawn' | 'trigger'>(
    'spawn',
  );

  const [protoVariant, setProtoVariant] = useState<'grouped' | 'feed'>(
    'grouped',
  );

  const [protoWidth, setProtoWidth] = useState<'desktop' | 'compact'>(
    'desktop',
  );

  const [notifFilter, setNotifFilter] = useState<'all' | 'unread'>('all');
  const [notifications, setNotifications] = useState<NotificationItem[]>(
    INITIAL_NOTIFICATIONS,
  );

  const [browserMode, setBrowserMode] = useState<'agent' | 'takeover'>('agent');
  const [selectedInvoice, setSelectedInvoice] = useState<string>('INV-4092');
  const [memorySaved, setMemorySaved] = useState(false);
  const [botApproved, setBotApproved] = useState(false);

  const toggleNotificationRead = (notifId: string) => {
    setNotifications(prev =>
      prev.map(n => (n.id === notifId ? {...n, unread: !n.unread} : n)),
    );
  };

  const unreadNotifications = notifications.filter(n => n.unread).length;
  const visibleNotifications =
    notifFilter === 'unread'
      ? notifications.filter(n => n.unread)
      : notifications;

  switch (id) {
    case 'bots-team':
      return (
        <div className="flex h-full w-full flex-col justify-center gap-2.5 p-5 sm:p-6">
          <div className="flex items-center gap-2 text-[12px] text-muted-soft">
            <BotFace
              face="citrus"
              shape="cushion"
              mood="working"
              size={22}
              seed="bug-monitor"
            />
            <span className="font-medium text-ink">Bug Monitor</span>
            <span>asked</span>
            <span className="inline-flex items-center gap-1.5 font-medium text-ink">
              <BotFace
                face="lagoon"
                shape="orb"
                mood="waiting"
                size={16}
                seed="feedback-triage"
              />
              Feedback Triage
            </span>
            <span className="min-w-0 flex-1 truncate text-muted-ink">
              “Are users hitting the checkout timeout too?”
            </span>
          </div>

          <div className="flex items-center justify-end gap-2">
            <div
              className="max-w-[82%] rounded-[18px] px-3.5 py-2 text-[12px] leading-relaxed text-ink"
              style={{
                backgroundColor: `color-mix(in srgb, ${botColor('lagoon')} 14%, var(--color-surface))`,
                border: `1px solid color-mix(in srgb, ${botColor('lagoon')} 26%, transparent)`,
              }}
            >
              Found 3 reports in #support and Gmail since the 10am deploy. All
              mention Safari timeouts, so I drafted a Linear bug ticket.
            </div>
          </div>

          <div className="flex items-start gap-2.5">
            <span className="mt-2.5 shrink-0">
              <BotFace
                face="lagoon"
                shape="orb"
                mood={botApproved ? 'done' : 'waiting'}
                size={22}
                seed="feedback-triage"
              />
            </span>
            <div className="min-w-0 flex-1 overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
              <div className="flex items-start justify-between gap-2 px-3.5 pt-2.5 pb-2">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-medium text-ink">
                    Create Urgent issue in Linear and alert #eng-oncall
                  </div>
                  <div className="text-[11px] text-muted-ink">
                    Feedback Triage needs your OK · surfaced in Bug Monitor
                  </div>
                </div>
                <span className="shrink-0 rounded-full border border-hairline-soft bg-surface px-2 py-0.5 text-[10px] text-muted-soft">
                  Hourly · :00
                </span>
              </div>
              <div className="flex items-center justify-end gap-1.5 border-t border-hairline-soft px-3 py-2">
                {botApproved ? (
                  <button
                    type="button"
                    onClick={() => setBotApproved(false)}
                    className="inline-flex items-center gap-1 text-[11px] text-muted-ink hover:text-ink"
                  >
                    <CheckIcon className="size-3" /> Allowed · Feedback Triage
                    filed it · Reset
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => setBotApproved(true)}
                      className="rounded-md px-2.5 py-1 text-[11px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
                    >
                      Don&apos;t allow
                    </button>
                    <button
                      type="button"
                      onClick={() => setBotApproved(true)}
                      className="rounded-md bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas transition-opacity hover:opacity-90"
                    >
                      Allow
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      );

    case 'bots-threads':
      return (
        <div className="flex h-full w-full flex-col justify-center gap-3 p-5 sm:p-6">
          <div className="flex items-center justify-between gap-2">
            <StageToggle
              value={botThreadMode}
              onChange={v => setBotThreadMode(v as 'spawn' | 'trigger')}
              options={[
                {value: 'spawn', label: 'Bot → creates thread'},
                {value: 'trigger', label: 'Thread → triggers bot'},
              ]}
            />
            <span className="text-[11px] text-muted-soft">
              {botThreadMode === 'spawn'
                ? 'Deep work offloaded'
                : 'Event-driven automation'}
            </span>
          </div>

          {botThreadMode === 'spawn' ? (
            <div className="flex flex-col gap-2.5 animate-in fade-in duration-150">
              <div className="flex items-center gap-2 text-[12px] text-muted-ink">
                <BotFace
                  face="iris"
                  shape="puff"
                  mood="done"
                  size={22}
                  seed="pricing-research"
                />
                <span>
                  <span className="font-medium text-ink">Pricing Research</span>{' '}
                  started a thread for the deep dive and got its answer back:
                </span>
              </div>

              <RunCard
                icon={<MessageSquareIcon size={14} />}
                label="Thread"
                progress="reported back"
                chip="Q4 Launch"
              >
                <div className="flex items-center gap-2.5 px-3 py-2 text-left">
                  <RunMark state="done" />
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">
                    Compare 4 competitor pricing tiers &amp; SSO limits
                  </span>
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-soft" />
                </div>
                <div className="border-t border-hairline-soft px-3 py-2 text-[12px] leading-relaxed text-muted-ink">
                  <span className="font-medium text-ink">Summary:</span> 3 of 4
                  vendors gate SAML SSO behind Enterprise ($45 to $60/seat).
                  Full matrix saved to Notion → Pricing Research.
                </div>
              </RunCard>
            </div>
          ) : (
            <div className="flex flex-col gap-2.5 animate-in fade-in duration-150">
              <div className="flex items-center gap-2.5 rounded-xl border border-hairline-soft bg-surface px-3.5 py-2.5 text-[12px]">
                <RunMark state="done" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-ink">
                    Customer interview synthesis (8 calls)
                  </div>
                  <div className="text-[11px] text-muted-soft">
                    Thread finished · matched trigger &ldquo;When any thread
                    finishes&rdquo;
                  </div>
                </div>
                <span className="inline-flex items-center gap-1 rounded-full border border-hairline-soft bg-surface-card px-2 py-0.5 text-[10px] font-medium text-ink">
                  <ZapIcon className="size-2.5" /> Fired
                </span>
              </div>

              <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
                <div className="flex items-center gap-2.5 px-3.5 py-2.5">
                  <BotFace
                    face="moss"
                    shape="drop"
                    mood="done"
                    size={26}
                    seed="notes-archiver"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-[12.5px] font-medium text-ink">
                      <span>Notes Archiver</span>
                      <span className="text-[11px] font-normal text-muted-soft">
                        · woken by trigger
                      </span>
                    </div>
                    <div className="text-[11px] text-muted-soft">
                      Gathers finished threads every 15m and logs highlights
                    </div>
                  </div>
                </div>
                <div className="mx-2 mb-2 rounded-[12px] border border-hairline-soft bg-surface px-3 py-2 text-[12px] text-muted-ink">
                  Added 3 key customer takeaways to{' '}
                  <span className="font-medium text-ink">
                    Notion → Weekly Insights
                  </span>{' '}
                  and linked the source thread.
                </div>
              </div>
            </div>
          )}
        </div>
      );

    case 'apps':
      return (
        <div className="flex h-full w-full flex-col justify-center gap-3 p-5 sm:p-6">
          <div className="ml-auto max-w-[88%] rounded-2xl border border-hairline-soft bg-surface px-3.5 py-2.5 text-[12.5px] leading-relaxed text-ink">
            Check{' '}
            <span className="inline-flex items-center gap-1 rounded-md border border-hairline-soft bg-surface-card px-1.5 py-0.5 text-[11.5px] font-medium">
              <BrandGlyph icon={siGmail} className="size-3" />
              Gmail
            </span>{' '}
            for Q4 launch notes, update{' '}
            <span className="inline-flex items-center gap-1 rounded-md border border-hairline-soft bg-surface-card px-1.5 py-0.5 text-[11.5px] font-medium">
              <BrandGlyph icon={siNotion} className="size-3" />
              Notion
            </span>{' '}
            and hold 30m on{' '}
            <span className="inline-flex items-center gap-1 rounded-md border border-hairline-soft bg-surface-card px-1.5 py-0.5 text-[11.5px] font-medium">
              <BrandGlyph icon={siGooglecalendar} className="size-3" />
              Calendar
            </span>
          </div>

          <RunCard
            icon={<PlugIcon size={14} />}
            label="3 connected apps"
            progress="done · 1.8s"
          >
            <div className="divide-y divide-hairline-soft">
              {[
                {
                  icon: siGmail,
                  app: 'Gmail',
                  action: 'Found thread "Q4 Launch Milestones" (4 messages)',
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
                  className="flex items-center gap-2.5 px-3 py-2 text-[12px]"
                >
                  <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-hairline-soft bg-surface-card text-ink">
                    <BrandGlyph icon={row.icon} className="size-3" />
                  </span>
                  <span className="font-medium text-ink">{row.app}</span>
                  <span className="min-w-0 flex-1 truncate text-muted-soft">
                    {row.action}
                  </span>
                  <CheckIcon className="size-3.5 shrink-0 text-muted-soft" />
                </div>
              ))}
            </div>
          </RunCard>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-soft">
            <span>Also connects:</span>
            {[
              {name: 'Linear', icon: siLinear},
              {name: 'Drive', icon: siGoogledrive},
              {name: 'Figma', icon: siFigma},
            ].map(a => (
              <span
                key={a.name}
                className="inline-flex items-center gap-1 rounded-full border border-hairline-soft bg-surface px-2 py-0.5 text-muted-ink"
              >
                <BrandGlyph icon={a.icon} className="size-2.5" />
                {a.name}
              </span>
            ))}
          </div>
        </div>
      );

    case 'views':
      return (
        <div className="flex h-full w-full items-center justify-center p-4 sm:p-5">
          <div className="w-full max-w-[560px]">
            <ViewCard callId="showcase-view" input={SAMPLE_VIEW_INPUT} />
          </div>
        </div>
      );

    case 'prototypes':
      return (
        <div className="flex h-full w-full flex-col justify-center gap-2.5 p-4 sm:p-5">
          <div className="ml-auto max-w-[90%] rounded-2xl border border-hairline-soft bg-surface px-3.5 py-2 text-[12px] leading-snug text-ink">
            Show me two versions of the notification popover so we can compare
            them
          </div>

          <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline-soft px-3.5 py-2">
              <div className="flex items-center gap-2 text-[12px] font-medium text-ink">
                <SparklesIcon className="size-3.5 text-muted-ink" />
                <span>Notification popover</span>
              </div>
              <div className="flex items-center gap-1.5">
                <StageToggle
                  value={protoVariant}
                  onChange={v => setProtoVariant(v as 'grouped' | 'feed')}
                  options={[
                    {value: 'grouped', label: 'A: Grouped'},
                    {value: 'feed', label: 'B: Feed'},
                  ]}
                />
                <div className="inline-flex items-center rounded-lg border border-hairline-soft bg-surface p-0.5">
                  <button
                    type="button"
                    aria-label="Desktop width"
                    onClick={() => setProtoWidth('desktop')}
                    className={cn(
                      'inline-flex size-6 items-center justify-center rounded-md transition-colors',
                      protoWidth === 'desktop'
                        ? 'bg-selected text-ink'
                        : 'text-muted-soft hover:text-ink',
                    )}
                  >
                    <MonitorIcon className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Compact width"
                    onClick={() => setProtoWidth('compact')}
                    className={cn(
                      'inline-flex size-6 items-center justify-center rounded-md transition-colors',
                      protoWidth === 'compact'
                        ? 'bg-selected text-ink'
                        : 'text-muted-soft hover:text-ink',
                    )}
                  >
                    <SmartphoneIcon className="size-3.5" />
                  </button>
                </div>
              </div>
            </div>

            <div className="flex h-[306px] justify-center overflow-y-auto bg-canvas">
              <div
                className={cn(
                  'flex w-full flex-col bg-surface transition-all duration-200 animate-in fade-in',
                  protoWidth === 'compact' &&
                    'max-w-[300px] border-x border-hairline-soft',
                )}
              >
                <div
                  className={cn(
                    'flex border-b border-hairline-soft px-3.5 py-2',
                    protoWidth === 'compact'
                      ? 'flex-col gap-2'
                      : 'items-center justify-between gap-2',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <BellIcon className="size-3.5 shrink-0 text-muted-ink" />
                      <span className="text-[12px] font-semibold text-ink">
                        Notifications
                      </span>
                      {protoWidth !== 'compact' && (
                        <div className="inline-flex shrink-0 items-center gap-0.5 rounded-md bg-surface-card p-0.5 text-[10px]">
                          <button
                            type="button"
                            onClick={() => setNotifFilter('all')}
                            className={cn(
                              'whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-colors',
                              notifFilter === 'all'
                                ? 'bg-selected text-ink'
                                : 'text-muted-soft hover:text-ink',
                            )}
                          >
                            All
                          </button>
                          <button
                            type="button"
                            onClick={() => setNotifFilter('unread')}
                            className={cn(
                              'whitespace-nowrap rounded px-1.5 py-0.5 font-medium transition-colors',
                              notifFilter === 'unread'
                                ? 'bg-selected text-ink'
                                : 'text-muted-soft hover:text-ink',
                            )}
                          >
                            Unread ({unreadNotifications})
                          </button>
                        </div>
                      )}
                    </div>
                    {protoWidth === 'compact' && (
                      <button
                        type="button"
                        onClick={() =>
                          unreadNotifications > 0
                            ? setNotifications(prev =>
                                prev.map(n => ({...n, unread: false})),
                              )
                            : setNotifications(INITIAL_NOTIFICATIONS)
                        }
                        className="shrink-0 whitespace-nowrap text-[10.5px] text-muted-ink transition-colors hover:text-ink"
                      >
                        {unreadNotifications > 0 ? 'Mark all read' : 'Reset'}
                      </button>
                    )}
                  </div>
                  {protoWidth === 'compact' ? (
                    <div className="grid grid-cols-2 gap-0.5 rounded-md bg-surface-card p-0.5 text-[10.5px]">
                      <button
                        type="button"
                        onClick={() => setNotifFilter('all')}
                        className={cn(
                          'whitespace-nowrap rounded py-0.5 font-medium transition-colors',
                          notifFilter === 'all'
                            ? 'bg-selected text-ink'
                            : 'text-muted-soft hover:text-ink',
                        )}
                      >
                        All
                      </button>
                      <button
                        type="button"
                        onClick={() => setNotifFilter('unread')}
                        className={cn(
                          'whitespace-nowrap rounded py-0.5 font-medium transition-colors',
                          notifFilter === 'unread'
                            ? 'bg-selected text-ink'
                            : 'text-muted-soft hover:text-ink',
                        )}
                      >
                        Unread ({unreadNotifications})
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() =>
                        unreadNotifications > 0
                          ? setNotifications(prev =>
                              prev.map(n => ({...n, unread: false})),
                            )
                          : setNotifications(INITIAL_NOTIFICATIONS)
                      }
                      className="shrink-0 whitespace-nowrap text-[10.5px] text-muted-ink transition-colors hover:text-ink"
                    >
                      {unreadNotifications > 0 ? 'Mark all read' : 'Reset'}
                    </button>
                  )}
                </div>

                {visibleNotifications.length === 0 ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-center">
                    <span className="text-[11.5px] text-muted-soft">
                      All caught up
                    </span>
                    <button
                      type="button"
                      onClick={() => setNotifications(INITIAL_NOTIFICATIONS)}
                      className="rounded-md border border-hairline-soft bg-surface-card px-2.5 py-1 text-[11px] font-medium text-ink transition-colors hover:bg-floor-hover"
                    >
                      Reset sample
                    </button>
                  </div>
                ) : protoVariant === 'grouped' ? (
                  <div className="divide-y divide-hairline-soft">
                    {(['Mentions', 'Updates'] as const).map(group => {
                      const groupItems = visibleNotifications.filter(
                        n => n.group === group,
                      );

                      if (groupItems.length === 0) return null;

                      return (
                        <div key={group}>
                          <div className="bg-surface-card/40 px-3.5 py-1 text-[10px] font-medium uppercase tracking-wider text-muted-soft">
                            {group}
                          </div>
                          <div className="divide-y divide-hairline-soft">
                            {groupItems.map(n => (
                              <button
                                key={n.id}
                                type="button"
                                onClick={() => toggleNotificationRead(n.id)}
                                className="flex w-full items-start gap-2.5 px-3.5 py-2 text-left transition-colors hover:bg-floor-hover"
                              >
                                <span
                                  className={cn(
                                    'mt-1.5 size-1.5 shrink-0 rounded-full',
                                    n.unread ? 'bg-ink' : 'bg-transparent',
                                  )}
                                />
                                <div className="min-w-0 flex-1">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="truncate text-[11.5px] font-medium text-ink">
                                      {n.title}
                                    </span>
                                    <span className="shrink-0 text-[10px] tabular-nums text-muted-soft">
                                      {n.time}
                                    </span>
                                  </div>
                                  <div className="truncate text-[10.5px] text-muted-soft">
                                    {n.detail}
                                  </div>
                                </div>
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="divide-y divide-hairline-soft">
                    {visibleNotifications.map(n => (
                      <button
                        key={n.id}
                        type="button"
                        onClick={() => toggleNotificationRead(n.id)}
                        className="flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-floor-hover"
                      >
                        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border border-hairline-soft bg-surface-card text-[10px] font-semibold text-ink">
                          {n.actor}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={cn(
                                'truncate text-[11.5px]',
                                n.unread
                                  ? 'font-semibold text-ink'
                                  : 'font-medium text-muted-ink',
                              )}
                            >
                              {n.title}
                            </span>
                            <span className="shrink-0 text-[10px] tabular-nums text-muted-soft">
                              {n.time}
                            </span>
                          </div>
                          <div className="truncate text-[10.5px] text-muted-soft">
                            {n.detail}
                          </div>
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      );

    case 'browser':
      return (
        <div className="flex h-full w-full flex-col justify-center gap-2.5 p-4 sm:p-5">
          <div className="overflow-hidden rounded-[14px] border border-hairline bg-surface shadow-sm">
            <div className="flex items-center gap-2 border-b border-hairline-soft bg-surface-card px-3 py-2">
              <div className="flex items-center gap-1 text-muted-soft">
                <ArrowLeftIcon className="size-3" />
                <ArrowRightIcon className="size-3 opacity-40" />
                <RotateCwIcon className="ml-0.5 size-3" />
              </div>
              <div className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md border border-hairline-soft bg-surface px-2.5 py-1 text-[11px] text-muted-ink">
                <LockIcon className="size-2.5 shrink-0 text-muted-soft" />
                <span className="truncate">
                  billing.acme-cloud.io/invoices?quarter=Q4
                </span>
              </div>
              <span className="shrink-0 rounded-full border border-hairline-soft bg-surface px-2 py-0.5 text-[10px] font-medium text-ink">
                Signed in
              </span>
            </div>

            <div className="space-y-2.5 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-[12.5px] font-semibold text-ink">
                    Q4 Vendor Invoices
                  </div>
                  <div className="text-[11px] text-muted-soft">
                    {browserMode === 'agent'
                      ? 'n8n Werk filtered unpaid invoices and selected the one due Friday'
                      : 'You are in control. Click any invoice row to inspect it.'}
                  </div>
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
                      : 'border-hairline-soft bg-surface-card text-ink hover:border-hairline-strong',
                  )}
                >
                  <HandIcon className="size-3" />
                  {browserMode === 'agent'
                    ? 'Take over'
                    : 'Hand back to n8n Werk'}
                </button>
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
                ].map(inv => {
                  const active = selectedInvoice === inv.id;

                  return (
                    <button
                      key={inv.id}
                      type="button"
                      onClick={() => setSelectedInvoice(inv.id)}
                      className={cn(
                        'flex w-full items-center gap-2.5 px-3 py-2 text-left text-[11.5px] transition-colors',
                        active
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
                      <span className="text-[10.5px] text-muted-soft">
                        {inv.due}
                      </span>
                      <span className="font-medium tabular-nums text-ink">
                        {inv.amount}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 rounded-[10px] border border-hairline-soft bg-surface px-3 py-2 text-[12px]">
            <CheckCircle2Icon className="size-3.5 shrink-0 text-success-ink" />
            <span className="min-w-0 flex-1 truncate text-ink">
              {browserMode === 'agent'
                ? `Extracted ${selectedInvoice} and matched it with your Q4 budget sheet`
                : 'Paused while you interact with the page'}
            </span>
            <span className="shrink-0 text-[11px] text-muted-soft">
              Open chat
            </span>
          </div>
        </div>
      );

    case 'memory':
      return (
        <div className="flex h-full w-full flex-col justify-center gap-3 p-5 sm:p-6">
          <div className="overflow-hidden rounded-[16px] border border-hairline bg-surface-card">
            <div className="flex items-center gap-2 px-4 pt-2.5 pb-2 text-[12px] font-medium text-ink">
              <BrainIcon className="size-3.5 text-muted-ink" />
              <span>{memorySaved ? 'Remembered' : 'Remember this?'}</span>
              <span className="text-[11px] font-normal text-muted-ink">
                · Your memory
              </span>
            </div>
            <div className="mx-2 flex flex-col gap-1 rounded-[12px] border border-hairline-soft bg-surface px-3 py-2.5">
              <p className="text-[12px] font-medium text-ink">
                Open executive updates with the outcome first, then keep bullets
                under four lines.
              </p>
              <p className="text-[11px] text-muted-ink">
                Applied across every workspace and bot automatically.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2 px-4 py-2">
              {memorySaved ? (
                <button
                  type="button"
                  onClick={() => setMemorySaved(false)}
                  className="inline-flex items-center gap-1 text-[11px] text-muted-ink hover:text-ink"
                >
                  <CheckIcon className="size-3" /> Saved to your memory · Undo
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => setMemorySaved(true)}
                    className="rounded-md px-2.5 py-1 text-[11px] text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    onClick={() => setMemorySaved(true)}
                    className="rounded-md bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas transition-opacity hover:opacity-90"
                  >
                    Remember
                  </button>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            {[
              'Weekly sync notes live in Notion → Team Hub',
              'Avoid scheduling calls before 10:30 AM',
            ].map(fact => (
              <div
                key={fact}
                className="flex items-start gap-2 rounded-xl border border-hairline-soft bg-surface px-3 py-2 text-[11px] text-muted-ink"
              >
                <CheckIcon className="mt-0.5 size-3 shrink-0 text-muted-soft" />
                <span>{fact}</span>
              </div>
            ))}
          </div>
        </div>
      );
  }
}
