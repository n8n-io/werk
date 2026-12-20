import type {ThreadSummary} from '@n8n-werk/protocol/host-api/types';
import {useEffect, useRef, useState} from 'react';

// At most one sidebar topic card is open at a time so moving down the sidebar never stacks popovers.
let activeCardId: string | null = null;
const cardListeners = new Set<() => void>();

function setActiveCard(id: string | null): void {
  if (activeCardId === id) return;
  activeCardId = id;
  for (const fn of cardListeners) fn();
}

export interface ThreadTopicHoverState {
  hasTopics: boolean;
  open: boolean;
  pos: {top: number; left: number} | null;
  onMouseEnter: (el: HTMLElement | null) => void;
  onMouseLeave: () => void;
  cancelClose: () => void;
  closeNow: () => void;
}

export function useThreadTopicHover(
  thread: ThreadSummary,
  disabled: boolean,
): ThreadTopicHoverState {
  const topics = thread.topics;
  const hasTopics = !disabled && Boolean(topics && topics.length >= 2);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{top: number; left: number} | null>(null);

  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);

  useEffect(() => {
    const sync = () => {
      if (activeCardId !== thread.id) setOpen(false);
    };

    cardListeners.add(sync);

    return () => {
      cardListeners.delete(sync);
      if (openTimer.current !== null) window.clearTimeout(openTimer.current);
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    };
  }, [thread.id]);

  const cancelTimers = () => {
    if (openTimer.current !== null) {
      window.clearTimeout(openTimer.current);
      openTimer.current = null;
    }

    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleOpen = (el: HTMLElement | null) => {
    if (!hasTopics || !el) return;
    cancelTimers();
    openTimer.current = window.setTimeout(() => {
      const rect = el.getBoundingClientRect();
      if (!rect) return;
      const estimatedHeight = 160;
      const top = Math.max(
        10,
        Math.min(rect.top - 4, window.innerHeight - estimatedHeight - 12),
      );

      setPos({top, left: rect.right + 8});
      setActiveCard(thread.id);
      setOpen(true);
    }, 220);
  };

  const scheduleClose = () => {
    if (!hasTopics) return;
    cancelTimers();
    closeTimer.current = window.setTimeout(() => {
      setOpen(false);
      if (activeCardId === thread.id) setActiveCard(null);
    }, 160);
  };

  const closeNow = () => {
    cancelTimers();
    setOpen(false);
    if (activeCardId === thread.id) setActiveCard(null);
  };

  return {
    hasTopics,
    open: hasTopics && open && pos !== null,
    pos,
    onMouseEnter: scheduleOpen,
    onMouseLeave: scheduleClose,
    cancelClose: cancelTimers,
    closeNow,
  };
}
