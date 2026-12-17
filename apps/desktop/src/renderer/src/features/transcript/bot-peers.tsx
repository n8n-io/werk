import {BotIcon} from 'lucide-react';
import {type ReactElement, type ReactNode, useContext} from 'react';

import {BOT_ROW} from '@/components/bot-row';
import {ThreadsContext} from '@/features/threads/threads-context';
import {host} from '@/lib/host';
import {flash} from '@/lib/motion';
import {cn} from '@/lib/utils';

import {BotAskCard} from './bot-ask-card';
import {type BotPeer, BotPeersContext} from './bot-peers-context';
import type {ToolItem} from './group-items';
import {answerIn, useOtherThread} from './other-thread';
import {revealIn, useRevealTarget} from './reveal';
import {UserMessageText} from './user-message-text';

function usePeer(by: {id?: string; name?: string}): BotPeer | undefined {
  const peers = useContext(BotPeersContext);
  const name = by.name?.trim().toLowerCase();

  return peers.find(p =>
    by.id ? p.id === by.id : p.name.trim().toLowerCase() === name,
  );
}

/** Another bot's name in a line about it ("From …", "Answer from …"): a click opens its conversation. */
export function BotName({id, name}: {id: string; name: string}): ReactElement {
  const peer = usePeer({id});
  if (!peer) return <>{name}</>;

  return (
    <button
      type="button"
      onClick={() => void host.openThread(peer.threadId)}
      className="cursor-pointer text-muted-ink underline-offset-2 hover:text-ink hover:underline"
    >
      {peer.name}
    </button>
  );
}

/**
 * Another bot in a line about it, its face then its name, inline: the left column is this bot's, who is doing the
 * asking. A click opens the other bot's conversation.
 */
function PeerTag({peer, name}: {peer?: BotPeer; name?: string}): ReactElement {
  const face = (
    <span className="flex size-4 shrink-0 items-center justify-center text-muted-soft">
      {peer ? peer.face(16) : <BotIcon size={13} />}
    </span>
  );

  return peer ? (
    <button
      type="button"
      onClick={() => void host.openThread(peer.threadId)}
      className="group/peer inline-flex shrink-0 cursor-pointer items-center gap-1.5 font-medium text-ink"
    >
      {face}
      <span className="underline-offset-2 group-hover/peer:underline">
        {peer.name}
      </span>
    </button>
  ) : (
    <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-ink">
      {face}
      {name}
    </span>
  );
}

/**
 * What one bot asked another, on the line about it: only its first words, since the user seldom needs it, and "View",
 * which opens the other bot's conversation at that message.
 */
function AskPreview({
  text,
  threadId,
}: {
  text: string;
  threadId?: string;
}): ReactElement {
  return (
    <>
      <span className="min-w-0 truncate text-muted-ink" title={text}>
        “{text.replace(/\s+/g, ' ').trim()}”
      </span>
      {threadId && (
        <button
          type="button"
          onClick={e => revealIn(threadId, text, e.currentTarget)}
          className="shrink-0 cursor-pointer text-muted-soft underline decoration-hairline-strong underline-offset-2 hover:text-ink hover:decoration-current"
        >
          View
        </button>
      )}
    </>
  );
}

/**
 * A bot this one handed work to, among its bubbles and under its icon, in its own words, on one line: "I asked
 * [face] Chief of Staff", how that's going in its own conversation (so a request stuck on the user's go-ahead there
 * is plain here), and the start of what it asked, with "View" to see it there. An answer to what that bot asked in an
 * earlier turn reads "I replied to [face] Chief of Staff" instead, with nothing to wait on.
 */
export function AskedBotRow({
  call,
  answered,
  reply,
}: {
  call: ToolItem;
  /** It reports back to a bot that had asked this one something, rather than asking it. */
  reply?: boolean;
  /** Its answer already came back, so how the other bot is getting on now is about something else. */
  answered?: boolean;
}): ReactElement {
  const asked = (call.input ?? {}) as {bot?: string; message?: string};
  const peer = usePeer({name: asked.bot});
  const threads = useContext(ThreadsContext);
  const thread =
    peer && !answered && !reply
      ? threads.find(t => t.id === peer.threadId)
      : undefined;

  const status = thread?.status;

  const how =
    status === 'waiting'
      ? 'Waiting for you'
      : status === 'running'
        ? (peer?.status ?? 'Working on it')
        : undefined;

  const target = useRevealTarget(asked.message);

  return (
    <div
      ref={target}
      data-asked-bot={peer?.id ?? ''}
      className="flex h-[22px] min-w-0 items-center gap-1.5 rounded-[8px] pr-3 pl-4 type-small whitespace-nowrap text-muted-soft"
    >
      <span className="shrink-0">{reply ? 'I replied to' : 'I asked'}</span>
      <PeerTag peer={peer} name={asked.bot} />
      {how && (
        <span
          className={cn(
            'shrink-0',
            status === 'waiting' ? 'text-ink' : 'animate-thinking',
          )}
        >
          <span className="text-muted-soft">· </span>
          {how}
        </span>
      )}
      {asked.message && (
        <AskPreview text={asked.message} threadId={peer?.threadId} />
      )}
    </div>
  );
}

/**
 * Scrolls to what this bot last asked `peerId` before `from`, and flashes it; false when it isn't in view to scroll
 * to, e.g. an older turn not shown.
 */
function showAsk(from: HTMLElement, peerId: string): boolean {
  const asks = [
    ...document.querySelectorAll<HTMLElement>(
      `[data-asked-bot="${CSS.escape(peerId)}"]`,
    ),
  ];

  const ask = asks.findLast(
    a => a.compareDocumentPosition(from) & Node.DOCUMENT_POSITION_FOLLOWING,
  );

  if (!ask) return false;
  flash(ask);

  return true;
}

/**
 * A message another bot sent into this one's conversation, under this bot's icon, as something that came to it to
 * handle, with the other bot's face and name inline. A request (`asked`) is a line, "I got a request from [face]
 * Standup bot", and the request in full on the right, like the user's messages, in the asking bot's colour. An answer (`replied`, `failed`) is only a line in this bot's words, "I got a reply from [face] Chief
 * of Staff to my question": its reply below says what came of it, and "my question" scrolls to what was asked.
 */
export function PeerMessage({
  avatar,
  id,
  name,
  kind,
  text,
}: {
  /** This bot's own face, on the left as for its bubbles. */
  avatar: ReactNode;
  id: string;
  name: string;
  kind: 'asked' | 'replied' | 'failed';
  text: string;
}): ReactElement {
  const peer = usePeer({id});
  const who = <PeerTag peer={peer} name={name} />;
  const target = useRevealTarget(kind === 'asked' ? text : undefined);

  // A request: this bot says who it came from, on the left; then the request itself on the right, where the user's
  // messages sit, as a bubble washed in the asking bot's colour.
  if (kind === 'asked')
    return (
      <>
        <div className={BOT_ROW}>
          <span className="flex size-[22px] shrink-0">{avatar}</span>
          <span className="flex h-[22px] min-w-0 items-center gap-1.5 pl-4 type-small whitespace-nowrap text-muted-soft">
            <span className="shrink-0">I got a request from</span>
            {who}
          </span>
        </div>
        <div
          ref={target}
          className="my-2 flex max-w-[80%] flex-col items-end self-end rounded-[20px]"
        >
          <UserMessageText text={text} tint={peer?.color} />
        </div>
      </>
    );

  return (
    <div className={BOT_ROW}>
      <span className="flex size-[22px] shrink-0">{avatar}</span>
      {
        <span
          className="flex h-[22px] min-w-0 items-center gap-1.5 truncate pl-4 type-small text-muted-soft"
          title={text}
        >
          {kind === 'failed' ? 'I got no answer from' : 'I got a reply from'}
          {who}
          to
          <button
            type="button"
            onClick={e =>
              !showAsk(e.currentTarget, id) &&
              peer &&
              void host.openThread(peer.threadId)
            }
            className="cursor-pointer text-muted-ink underline decoration-hairline-strong underline-offset-2 hover:text-ink hover:decoration-current"
          >
            my question
          </button>
        </span>
      }
    </div>
  );
}

/**
 * What the bots this one asked are stuck on, answerable at the foot of its chat, after its latest words, rather than
 * only in their own chats: `names` are the bots with a request still open.
 */
export function AskedBotsWaiting({
  names,
}: {
  names: readonly string[];
}): ReactElement {
  return (
    <>
      {names.map(name => (
        <PeerWaiting key={name} name={name} />
      ))}
    </>
  );
}

function PeerWaiting({name}: {name: string}): ReactElement | null {
  const peer = usePeer({name});
  const threads = useContext(ThreadsContext);
  const thread = peer ? threads.find(t => t.id === peer.threadId) : undefined;
  const waiting = thread?.status === 'waiting';
  const other = useOtherThread(waiting ? thread : undefined);
  if (!peer || !waiting || !other?.pending.length) return null;

  const answer = answerIn(peer.threadId);

  return (
    <>
      {other.pending.map(p => (
        <BotAskCard
          key={p.id}
          name={peer.name}
          avatar={peer.face(22)}
          item={p}
          onAnswer={answer}
          onOpen={() => void host.openThread(peer.threadId)}
        />
      ))}
    </>
  );
}
