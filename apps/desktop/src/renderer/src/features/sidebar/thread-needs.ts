import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';

/** The haloed dot every thread state uses, wherever it shows: thread rows, place headers, the title bar's switcher. */
export const NEED_DOT = {
  waiting:
    'size-1.5 rounded-full bg-attention shadow-[0_0_0_2px_var(--color-attention-ring)]',
  running:
    'size-1.5 rounded-full bg-muted-ink shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-muted-ink)_45%,transparent)]',
  interrupted:
    'size-1.5 rounded-full bg-danger shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-danger)_45%,transparent)]',
  failed:
    'size-1.5 rounded-full bg-danger shadow-[0_0_0_2px_color-mix(in_oklab,var(--color-danger)_45%,transparent)]',
  unread:
    'size-1.5 rounded-full bg-unread shadow-[0_0_0_2px_var(--color-unread-ring)]',
} as const;

/** Whether ThreadStatusMark draws anything for the thread. */
export const hasMark = (t: ThreadSummary): boolean =>
  t.status === 'running' ||
  t.status === 'waiting' ||
  t.failed ||
  t.interrupted ||
  t.unread;

/** The most urgent thing a hidden machine's threads need, as a dot, so switching away never hides a waiting thread. */
export function sideNeed(threads: ThreadSummary[]) {
  if (threads.some(t => t.status === 'waiting'))
    return {
      dot: NEED_DOT.waiting,
      label: 'Needs input',
      tone: 'text-attention-ink',
      text: 'a thread needs approval',
    };
  if (threads.some(t => t.status === 'running'))
    return {
      dot: NEED_DOT.running,
      label: 'Running',
      tone: 'text-muted-soft',
      text: 'a thread is running',
    };
  if (threads.some(t => t.failed))
    return {
      dot: NEED_DOT.failed,
      label: 'Failed',
      tone: 'text-danger',
      text: 'a thread failed',
    };
  if (threads.some(t => t.interrupted))
    return {
      dot: NEED_DOT.interrupted,
      label: 'Interrupted',
      tone: 'text-danger',
      text: 'a thread was interrupted',
    };
  if (threads.some(t => t.unread))
    return {
      dot: NEED_DOT.unread,
      label: 'Finished',
      tone: 'text-muted-soft',
      text: 'a thread finished, not read yet',
    };

  return null;
}

/** The thread behind sideNeed's dot: the one to open when it's clicked. */
export function neediest(threads: ThreadSummary[]): ThreadSummary | null {
  return (
    threads.find(t => t.status === 'waiting') ??
    threads.find(t => t.status === 'running') ??
    threads.find(t => t.failed) ??
    threads.find(t => t.interrupted) ??
    threads.find(t => t.unread) ??
    null
  );
}
