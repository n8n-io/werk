import {
  awaitsReply,
  type CommentAnchor,
  commentsMessage,
  type CommentThread,
  isUnsent,
} from '@n8n-loop/protocol/host-api/comments';
import {useState} from 'react';

import {notify} from '@/lib/notify';

import {
  AGENT_NAME,
  editThreadComments,
  useThreadComments,
} from './comment-store';
import {useArtifacts} from './context';

/** Where a pin is in the page's viewport, as the page reports it; `found: false` when its element is gone. */
export interface Place {
  x: number;
  y: number;
  found: boolean;
}

/** Where a sent comment is: the agent works on it now, or it waits behind the response that runs. */
export type Progress = 'working' | 'waiting';

/** Counts the sends, so each one's queue key is its own and never replaces another. */
let sends = 0;

/** The queue key each sent comment went with, to tell one that waits in the queue from one the agent works on. */
const sentKeys = new Map<string, string>();

/**
 * The comments on one page of an artifact, and what the user does with them in its tab: comment mode, the comment
 * being written, the open thread, and sending to the agent. `enabled` is false where the tab can't comment (on
 * mobile, or comparing versions); comments also need a thread and a way to send to it.
 */
export function usePageComments({
  group,
  page,
  title,
  version,
  enabled,
}: {
  group: string;
  page: string;
  title: string;
  version: number;
  enabled: boolean;
}) {
  const {threadId, fix, commentsRevision} = useArtifacts();
  const threads = useThreadComments(threadId, commentsRevision).filter(
    t => t.group === group && t.page === page,
  );

  const canComment = enabled && !!threadId && !!fix;
  const [commenting, setCommenting] = useState(false);
  const [draft, setDraft] = useState<CommentAnchor | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [places, setPlaces] = useState<Map<string, Place>>(new Map());
  const [reveal, setReveal] = useState<{id: string} | null>(null);

  const open = threads.filter(t => t.status === 'open');
  const unsent = open.filter(isUnsent);

  const progress = (t: CommentThread): Progress | null => {
    if (!fix || !awaitsReply(t)) return null;
    const key = sentKeys.get(t.id);
    if (key && fix.queued(key)) return 'waiting';

    return fix.busy ? 'working' : null;
  };

  const send = async (list: CommentThread[]) => {
    if (!threadId || !fix || !list.length) return;
    const key = `loop-comments:${++sends}`;
    fix.send(commentsMessage(title, version, list), key);
    for (const t of list) sentKeys.set(t.id, key);
    await editThreadComments(threadId, {op: 'sent', ids: list.map(t => t.id)});
    const what = list.length === 1 ? 'The comment' : `${list.length} comments`;
    notify(
      fix.busy
        ? `${what} will go to ${AGENT_NAME} after the current response`
        : `${what} went to ${AGENT_NAME}`,
    );
  };

  return {
    canComment,
    threads,
    openCount: open.length,
    unsent,
    working: open.filter(t => progress(t) === 'working').length,
    waiting: open.filter(t => progress(t) === 'waiting').length,
    progress,
    commenting: canComment && commenting,
    draft,
    activeId,
    places,
    reveal,
    setPlaces,
    setActiveId,

    toggleCommenting() {
      setCommenting(c => !c);
      setDraft(null);
    },

    /** The user clicked the page in comment mode: a new comment goes there. */
    pick(anchor: CommentAnchor) {
      setActiveId(null);
      setDraft(anchor);
    },

    cancelDraft: () => setDraft(null),

    /** Opens a thread from the panel and scrolls the page to its pin. */
    show(id: string) {
      setDraft(null);
      setActiveId(id);
      setReveal({id});
    },

    /** Posts the new comment; comment mode stays on for the next one. */
    async add(text: string, sendNow: boolean) {
      if (!threadId || !draft) return;
      setDraft(null);
      const all = await editThreadComments(threadId, {
        op: 'add',
        group,
        page,
        version,
        anchor: draft,
        text,
      });

      const made = all?.at(-1);
      if (made && sendNow) await send([made]);
    },

    async reply(t: CommentThread, text: string, sendNow: boolean) {
      if (!threadId) return;
      const all = await editThreadComments(threadId, {
        op: 'reply',
        id: t.id,
        text,
      });

      const after = all?.find(x => x.id === t.id);
      if (after && sendNow) await send([after]);
    },

    sendUnsent: () => send(unsent),

    setStatus(t: CommentThread, status: 'open' | 'resolved') {
      if (!threadId) return;
      void editThreadComments(threadId, {op: 'status', id: t.id, status});
      if (status === 'resolved') setActiveId(null);
    },

    remove(t: CommentThread) {
      if (!threadId) return;
      void editThreadComments(threadId, {op: 'delete', id: t.id});
      setActiveId(null);
    },

    /** Escape closes the open comment first, then leaves comment mode. False when there was nothing to close. */
    escape(): boolean {
      if (draft || activeId) {
        setDraft(null);
        setActiveId(null);

        return true;
      }

      if (canComment && commenting) {
        setCommenting(false);

        return true;
      }

      return false;
    },
  };
}
