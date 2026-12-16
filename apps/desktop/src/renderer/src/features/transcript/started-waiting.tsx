import {MessageSquareIcon} from 'lucide-react';
import {type ReactElement, useContext} from 'react';

import {
  formatWaitingSource,
  type WaitingSource,
} from '@/features/bots/bot-tree';
import {ThreadsContext} from '@/features/threads/threads-context';
import {host} from '@/lib/host';

import {BotAskCard} from './bot-ask-card';
import {BotPeersContext} from './bot-peers-context';
import {answerIn, useOtherThread} from './other-thread';

/** Let a manager answer requests from its own started threads and its team. */
export function StartedThreadsWaiting({
  ids,
  sources,
}: {
  ids?: readonly string[];
  sources?: readonly WaitingSource[];
}): ReactElement {
  return (
    <>
      {ids?.map(id => (
        <ThreadWaiting key={id} id={id} />
      ))}
      {sources?.map(source => (
        <ThreadWaiting
          key={source.threadId}
          id={source.threadId}
          source={source}
        />
      ))}
    </>
  );
}

function ThreadWaiting({
  id,
  source,
}: {
  id: string;
  source?: WaitingSource;
}): ReactElement | null {
  const threads = useContext(ThreadsContext);
  const peers = useContext(BotPeersContext);
  const thread = threads.find(t => t.id === id);
  const waiting = thread?.status === 'waiting';
  const other = useOtherThread(waiting ? thread : undefined);
  if (!thread || !waiting || !other?.pending.length) return null;

  const answer = answerIn(id);
  const peer =
    source && source.kind !== 'started-thread'
      ? peers.find(p => p.id === source.botId)
      : undefined;

  return (
    <>
      {other.pending.map(p => (
        <BotAskCard
          key={p.id}
          name={
            source ? formatWaitingSource(source) : thread.title || 'A thread'
          }
          avatar={
            peer?.face(22) ?? (
              <span className="flex size-[22px] items-center justify-center rounded-full bg-surface-card text-muted-ink">
                <MessageSquareIcon size={12} />
              </span>
            )
          }
          item={p}
          onAnswer={answer}
          onOpen={() => void host.openThread(id)}
        />
      ))}
    </>
  );
}
