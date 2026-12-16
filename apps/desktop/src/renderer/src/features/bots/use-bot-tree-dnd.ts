import type {Bot} from '@n8n-loop/protocol/host-api/bots';
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from 'react';

import {
  type BotDropTarget,
  computeDropTarget,
  type FlatBotNode,
  siblingCountOf,
} from './bot-tree';

interface Drag {
  id: string;
  drop: BotDropTarget;
}

export function useBotTreeDnd(
  bots: readonly Bot[],
  rows: readonly FlatBotNode[],
  onMove: (id: string, index: number, parentId: string | null) => void,
  maxDepth?: number,
): {
  drag: Drag | null;
  ref: (id: string) => (node: HTMLElement | null) => void;
  onPointerDown: (id: string, event: ReactPointerEvent) => void;
  moveBy: (row: FlatBotNode, by: number) => void;
} {
  const [drag, setDrag] = useState<Drag | null>(null);
  const nodes = useRef(new Map<string, HTMLElement>());
  const cancel = useRef<(() => void) | null>(null);
  const latest = useRef({bots, rows, onMove, maxDepth});
  useEffect(() => {
    latest.current = {bots, rows, onMove, maxDepth};
  }, [bots, rows, onMove, maxDepth]);

  useEffect(() => () => cancel.current?.(), []);

  function resolveDrop(
    id: string,
    {clientX: x, clientY: y}: PointerEvent,
  ): BotDropTarget | null {
    const {bots: all, rows: visible, maxDepth: limit} = latest.current;
    const bounds = nodes.current
      .get(id)
      ?.parentElement?.getBoundingClientRect();

    if (
      !bounds ||
      x < bounds.left ||
      x > bounds.right ||
      y < bounds.top ||
      y > bounds.bottom
    )
      return null;

    for (const row of visible) {
      const rect = nodes.current.get(row.bot.id)?.getBoundingClientRect();
      if (!rect || y > rect.bottom) continue;

      return computeDropTarget(
        all,
        id,
        row,
        (y - rect.top) / Math.max(1, rect.height),
        limit,
      );
    }

    return {
      targetId: null,
      kind: 'top-level-end',
      parentId: null,
      index: siblingCountOf(all, null, id),
      depth: 0,
      valid: true,
    };
  }

  function onPointerDown(id: string, event: ReactPointerEvent) {
    if (event.button !== 0 || bots.length < 2 || cancel.current) return;
    const {clientX, clientY, pointerId} = event;
    let active = false;
    let cancelled = false;
    const cursor = document.body.style.cursor;

    function move(e: PointerEvent) {
      if (cancelled || pointerId !== e.pointerId) return;
      if (!active && Math.hypot(e.clientX - clientX, e.clientY - clientY) < 5)
        return;
      active = true;
      const drop = resolveDrop(id, e);
      document.body.style.cursor = drop?.valid ? 'grabbing' : 'not-allowed';
      setDrag(drop ? {id, drop} : null);
    }

    function stop() {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      window.removeEventListener('keydown', key, true);
      cancel.current = null;
      if (!active) return;
      document.body.style.cursor = cursor;
      setDrag(null);
    }

    function up(e: PointerEvent) {
      if (pointerId !== e.pointerId) return;
      stop();
      if (!active) return;

      const swallow = (click: MouseEvent) => {
        click.stopPropagation();
        click.preventDefault();
      };

      window.addEventListener('click', swallow, {once: true, capture: true});
      setTimeout(() => window.removeEventListener('click', swallow, true), 0);
      if (cancelled) return;
      const drop = resolveDrop(id, e);
      if (drop?.valid) latest.current.onMove(id, drop.index, drop.parentId);
    }

    function key(e: KeyboardEvent) {
      if (e.key !== 'Escape' || !active) return;
      e.preventDefault();
      e.stopPropagation();
      // Keep pointerup listening to suppress the release click, even after a long hold.
      cancelled = true;
      document.body.style.cursor = cursor;
      setDrag(null);
    }

    cancel.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    window.addEventListener('keydown', key, true);
  }

  return {
    drag,
    ref: (id: string) => (node: HTMLElement | null) => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
    },
    onPointerDown,
    moveBy(row: FlatBotNode, by: number) {
      const index = row.siblingIndex + by;
      if (index >= 0 && index < row.siblingCount)
        onMove(row.bot.id, index, row.parentId);
    },
  };
}
