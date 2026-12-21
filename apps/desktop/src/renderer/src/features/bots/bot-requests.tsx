import type {
  Bot,
  BotRequest,
  BotRequestState,
  BotsView,
} from '@n8n-werk/protocol/host-api/bots';
import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {
  type ReactElement,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from 'react';

import {ComposerTab} from '@/components/composer-tab';
import {ChevronRightIcon} from '@/components/icons';
import {Button} from '@/components/ui/button';
import {ThreadsContext} from '@/features/threads/threads-context';
import {
  answerIn,
  BotAskCard,
  type BotPeer,
  BotPeersContext,
  useOtherThread,
} from '@/features/transcript';
import {host} from '@/lib/host';
import {relativeTime} from '@/lib/relative-time';
import {cn} from '@/lib/utils';

import {botLook} from './bot-look';

/**
 * What the requests line and panel need around them outside the conversation: the other bots, to show and open, and
 * the threads, to find the cards they wait on.
 */
export function BotRequestsScope({
  bot,
  view,
  threads,
  children,
}: {
  bot: Bot;
  view: BotsView | null;
  threads: readonly ThreadSummary[];
  children: ReactNode;
}): ReactElement {
  const peers = useMemo(() => botLook(bot, view).peers ?? [], [bot, view]);

  return (
    <ThreadsContext.Provider value={threads}>
      <BotPeersContext.Provider value={peers}>
        {children}
      </BotPeersContext.Provider>
    </ThreadsContext.Provider>
  );
}

const isNow = (s: BotRequestState) => s === 'needs-you' || s === 'working';

/** A request's state in a few quiet words. */
function stateWords(r: BotRequest): string {
  switch (r.state) {
    case 'needs-you':
      return 'Needs you';
    case 'working':
      return r.status ?? 'Working';
    case 'queued':
      return 'Up next';
    case 'stopped':
      return 'Stopped';
    case 'failed':
      return "Couldn't finish";
    default:
      return 'Answered';
  }
}

/** What one bot is doing for this one, in a few words: the most pressing of its requests. */
function peerWords(name: string, list: readonly BotRequest[]): string {
  const first =
    list.find(r => r.state === 'needs-you') ??
    list.find(r => r.state === 'working') ??
    list[0];

  if (!first) return name;

  if (first.state === 'needs-you') return `${name} needs you`;
  if (first.state === 'queued') return `${name} is up next`;

  return first.status
    ? `${name}: ${first.status.charAt(0).toLowerCase()}${first.status.slice(1)}`
    : `${name} is working on it`;
}

/**
 * One quiet line above a bot's message box while requests it handed other bots are open: who's on them and what each
 * is doing, so a request that scrolled out of view isn't forgotten. Nothing when none is open. A click opens them all
 * in the right panel.
 */
export function RequestsLine({
  requests,
  open,
  onOpen,
}: {
  requests: readonly BotRequest[] | undefined;
  /** The requests panel is open. */
  open: boolean;
  onOpen: () => void;
}): ReactElement | null {
  const peers = useContext(BotPeersContext);
  const live = (requests ?? []).filter(
    r => isNow(r.state) || r.state === 'queued',
  );

  if (live.length === 0) return null;

  // One entry per bot, the ones that need the user first.
  const byBot = new Map<string, BotRequest[]>();
  for (const r of live) byBot.set(r.toId, [...(byBot.get(r.toId) ?? []), r]);
  const bots = [...byBot.entries()].sort(
    ([, a], [, b]) =>
      Number(b.some(r => r.state === 'needs-you')) -
      Number(a.some(r => r.state === 'needs-you')),
  );

  return (
    <ComposerTab>
      <button
        type="button"
        onClick={onOpen}
        aria-pressed={open}
        className={cn(
          'flex w-full cursor-pointer items-center gap-2 rounded-t-[16px] py-2 pr-3 pl-4 text-left text-muted-ink transition-colors hover:text-ink',
          open && 'text-ink',
        )}
      >
        <span className="flex shrink-0 -space-x-1">
          {bots.map(([id]) => (
            <span key={id} className="flex size-4">
              {peers.find(p => p.id === id)?.face(16)}
            </span>
          ))}
        </span>
        <span className="min-w-0 flex-1 truncate">
          {bots
            .map(([id, list]) =>
              peerWords(
                peers.find(p => p.id === id)?.name ?? list[0]?.toName ?? '',
                list,
              ),
            )
            .join(' · ')}
        </span>
        <ChevronRightIcon size={13} className="shrink-0" />
      </button>
    </ComposerTab>
  );
}

/**
 * The right panel in a bot's conversation: every request it handed other bots that's open, or ended lately without an
 * answer, grouped by what the user can do about it. A request waiting on the user carries its card here too.
 */
export function RequestsPanel({
  requests,
}: {
  requests: readonly BotRequest[] | undefined;
}): ReactElement {
  const list = [...(requests ?? [])].sort(
    (a, b) => Number(b.state === 'needs-you') - Number(a.state === 'needs-you'),
  );

  const now = list.filter(r => isNow(r.state));
  const next = list.filter(r => r.state === 'queued');
  const ended = list.filter(r => r.state === 'stopped' || r.state === 'failed');

  if (list.length === 0)
    return (
      <p className="px-4 py-2 type-small text-muted-ink">
        No requests to other bots right now. Ones this bot hands off show here
        until they're answered.
      </p>
    );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-3 pb-4">
      <Group label="Now" items={now} />
      <Group label="Up next" items={next} />
      <Group label="Ended without an answer" items={ended} />
    </div>
  );
}

function Group({
  label,
  items,
}: {
  label: string;
  items: readonly BotRequest[];
}): ReactNode {
  if (items.length === 0) return null;

  return (
    <section className="flex flex-col gap-1">
      <h3 className="px-1 type-caption text-muted-soft">{label}</h3>
      {items.map(r => (
        <RequestRow key={r.id} request={r} />
      ))}
    </section>
  );
}

/** The cards the other bot waits on: the same card as at the foot of this bot's chat, without the face the row shows. */
function PeerCards({peer}: {peer: BotPeer}): ReactElement | null {
  const threads = useContext(ThreadsContext);
  const thread = threads.find(t => t.id === peer.threadId);
  const other = useOtherThread(
    thread?.status === 'waiting' ? thread : undefined,
  );

  if (!other?.pending.length) return null;

  const answer = answerIn(peer.threadId);

  return (
    <>
      {other.pending.map(p => (
        <BotAskCard key={p.id} name={peer.name} item={p} onAnswer={answer} />
      ))}
    </>
  );
}

function RequestRow({request: r}: {request: BotRequest}): ReactElement {
  const peer: BotPeer | undefined = useContext(BotPeersContext).find(
    p => p.id === r.toId,
  );

  // One needing the user opens on its card, also when it comes to need them later; the rest show their first lines
  // until opened. A click decides from then on.
  const [chosen, setOpen] = useState<boolean>();
  const open = chosen ?? r.state === 'needs-you';

  return (
    <div className="flex flex-col gap-2 rounded-[12px] px-1 py-1.5">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        className="flex cursor-pointer items-start gap-2 text-left"
      >
        <span className="mt-px flex size-[18px] shrink-0">
          {peer?.face(18)}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-baseline gap-1.5 type-small">
            <span className="shrink-0 text-ink">{peer?.name ?? r.toName}</span>
            <span
              className={cn(
                'min-w-0 truncate',
                r.state === 'needs-you' ? 'text-ink' : 'text-muted-ink',
              )}
            >
              {stateWords(r)}
            </span>
            {r.at !== undefined && (
              <span className="ml-auto shrink-0 type-caption text-muted-soft">
                {relativeTime(r.at)}
              </span>
            )}
          </span>
          <span
            className={cn(
              'type-small text-muted-ink',
              open ? 'whitespace-pre-wrap' : 'line-clamp-2',
            )}
          >
            {r.text}
          </span>
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2 pl-[26px]">
          {r.state === 'needs-you' && peer && <PeerCards peer={peer} />}
          {peer && (
            <Button
              variant="ghost"
              size="sm"
              className="self-start text-muted-ink"
              onClick={() => void host.openThread(peer.threadId)}
            >
              Open {peer.name}'s chat
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
