import {
  type DragEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {cn} from '@/lib/utils';

import type {Divider, Edge, PaneResize, ShownPane} from './layout';
import {
  DragContext,
  type Held,
  HeldContext,
  type TabDrag,
  usePaneDrag,
} from './pane-drag';
import {paneStyle, pct} from './pane-style';
import type {PaneLayoutState} from './use-pane-layout';

/** What a dragged tab carries, so only a tab's drag lands on a pane. */
const TAB_TYPE = 'application/x-n8n-werk-tab';

/** No pane is dragged narrower or shorter than this. */
const MIN_PANE = 240;

type Zone = Edge | 'center';

/** The part of a pane a point is over: an edge within a quarter of the way in, else the middle. */
function zoneAt(box: DOMRect, x: number, y: number): Zone {
  const fx = (x - box.left) / box.width;
  const fy = (y - box.top) / box.height;

  const edges: [Edge, number][] = [
    ['left', fx],
    ['right', 1 - fx],
    ['top', fy],
    ['bottom', 1 - fy],
  ];

  const [edge, distance] = edges.reduce((a, b) => (b[1] < a[1] ? b : a));

  return distance < 0.25 ? edge : 'center';
}

const ZONE: Record<Zone, string> = {
  center: 'inset-0',
  left: 'inset-y-0 left-0 w-1/2',
  right: 'inset-y-0 right-0 w-1/2',
  top: 'inset-x-0 top-0 h-1/2',
  bottom: 'inset-x-0 bottom-0 h-1/2',
};

function createHoldTimer() {
  let id: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (id !== null) {
      clearTimeout(id);
      id = null;
    }
  };

  return {
    cancel,
    schedule(fn: () => void) {
      cancel();
      id = setTimeout(() => {
        id = null;
        fn();
      }, 0);
    },
  };
}

export function PaneDragProvider({
  children,
  enabled,
}: {
  children: ReactNode;
  enabled: boolean;
}) {
  const [held, setHeld] = useState<Held | null>(null);
  const timer = useMemo(() => createHoldTimer(), []);
  useEffect(() => timer.cancel, [timer]);

  const active = useRef<Held | null>(null);
  const endDrag = useCallback(() => {
    active.current = null;
    timer.cancel();
    setHeld(null);
  }, [timer]);

  const drag = useMemo<TabDrag<Held>>(
    () => ({
      start: (tab, e) => {
        e.dataTransfer.setData(TAB_TYPE, typeof tab === 'string' ? tab : 'new');
        e.dataTransfer.effectAllowed = 'move';
        // Once the drag is under way: drawing over the page as it starts would end it.
        active.current = tab;
        timer.schedule(() => setHeld(tab));

        // A virtual row may unmount after a different drag has started.
        return () => {
          if (active.current === tab) endDrag();
        };
      },
      end: endDrag,
    }),
    [timer, endDrag],
  );

  return (
    <DragContext.Provider value={enabled ? drag : null}>
      <HeldContext.Provider value={enabled ? held : null}>
        {children}
      </HeldContext.Provider>
    </DragContext.Provider>
  );
}

/**
 * The panes' frames over the thread area: each one's tab strip, the lines between them that drag to resize, and,
 * while a tab is dragged, where it can be dropped. What the panes show is drawn under these, placed by
 * `paneBodyStyle`.
 */
export function PaneFrames({
  layout,
  strip,
}: {
  layout: PaneLayoutState;
  /** A pane's tab strip. `drag` is absent when there's nowhere to drag a tab to. */
  strip: (pane: ShownPane, drag: TabDrag | undefined) => ReactNode;
}) {
  const drag = usePaneDrag();
  const held = useContext(HeldContext);
  const {panes} = layout;
  // A tab that closed while dragged never reports the end of its drag.
  const dragging =
    typeof held === 'string' && !layout.paneOf(held) ? null : held;

  const draggingId = typeof dragging === 'string' ? dragging : dragging?.id;
  const canDrag = panes.length > 1 || (panes[0]?.tabs.length ?? 0) > 1;

  return (
    <>
      {panes.map(pane => (
        <div
          key={pane.id}
          data-pane={pane.id}
          // What it shows, for whoever finds the keyboard on its strip (lib/focus).
          data-front={pane.front}
          data-focused={pane.id === layout.focus || undefined}
          style={paneStyle(pane.rect)}
          className="pointer-events-none absolute z-10 flex flex-col"
        >
          <div className="pointer-events-auto relative shrink-0">
            {strip(pane, canDrag && drag ? drag : undefined)}
            {drag &&
              dragging &&
              draggingId &&
              layout.paneOf(draggingId)?.id !== pane.id && (
                <StripZone
                  onDrop={() => {
                    dropTab(layout, dragging, pane.id);
                    drag.end();
                  }}
                />
              )}
          </div>
          {drag && dragging && (
            <DropZone
              pane={pane}
              tab={dragging}
              layout={layout}
              onDone={drag.end}
            />
          )}
        </div>
      ))}
      {layout.dividers.map(d => (
        <PaneDivider
          key={`${d.split}:${d.before}`}
          divider={d}
          layoutKey={layout.key}
          onResize={layout.resizeTo}
          onEnd={layout.endResize}
        />
      ))}
    </>
  );
}

function dropTab(
  layout: PaneLayoutState,
  held: Held,
  pane: string,
  zone: Zone = 'center',
) {
  if (typeof held === 'string') {
    if (zone === 'center') layout.moveTo(held, pane);
    else layout.splitOff(held, pane, zone);

    return;
  }

  held.open(pane, zone === 'center' ? undefined : zone);
}

const DROP = 'bg-cta/12 ring-1 ring-cta/40 ring-inset';

/** A pane's strip while a tab of another pane is dragged: dropped here it joins the pane's tabs, at their end. */
function StripZone({onDrop}: {onDrop: () => void}) {
  const [over, setOver] = useState(false);

  return (
    <div
      className={cn('absolute inset-0', over && DROP)}
      onDragOver={e => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={e => {
        e.preventDefault();
        onDrop();
      }}
    />
  );
}

/** A pane's body while a tab is dragged: dropped in the middle the tab joins the pane, on an edge it splits it. */
function DropZone({
  pane,
  tab,
  layout,
  onDone,
}: {
  pane: ShownPane;
  tab: Held;
  layout: PaneLayoutState;
  onDone: () => void;
}) {
  const [zone, setZone] = useState<Zone | null>(null);

  // The middle of the pane the tab is already in does nothing, and a pane's only tab can't split from itself.
  const over = (e: DragEvent<HTMLDivElement>): Zone | null => {
    const at = zoneAt(
      e.currentTarget.getBoundingClientRect(),
      e.clientX,
      e.clientY,
    );

    const id = typeof tab === 'string' ? tab : tab.id;
    const source = layout.paneOf(id);
    if (!source) return at;
    const allowed =
      at === 'center' ? source.id !== pane.id : layout.canSplit(id, pane.id);

    return allowed ? at : null;
  };

  return (
    <div
      // Read by the browser tab, whose page is drawn over the window and would hide this: it steps aside.
      data-slot="pane-drop"
      className="pointer-events-auto relative min-h-0 flex-1"
      onDragOver={e => {
        const at = over(e);
        setZone(at);
        if (!at) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      }}
      onDragLeave={() => setZone(null)}
      onDrop={e => {
        e.preventDefault();
        const at = over(e);
        if (at) dropTab(layout, tab, pane.id, at);
        onDone();
      }}
    >
      {zone && (
        <div
          className={cn(
            'pointer-events-none absolute transition-[inset,width,height] duration-(--duration-fast) ease-(--ease-out)',
            DROP,
            ZONE[zone],
          )}
        />
      )}
    </div>
  );
}

/** The line between two panes. Drag to resize them; double-click to share the space evenly. */
function PaneDivider({
  divider,
  layoutKey,
  onResize,
  onEnd,
}: {
  divider: Divider;
  /** The thread whose layout this is. */
  layoutKey: string | null;
  onResize: (at: PaneResize) => void;
  onEnd: (at: PaneResize | null) => void;
}) {
  const row = divider.dir === 'row';
  const [first, second] = divider.sizes;
  const total = first + second;

  // Where the drag began, and the sizes then: the divider's own change under it as it moves. And the layout it began
  // in: with another thread shown under the pointer, a split of the same name isn't this drag's to resize.
  const start = useRef<{
    pos: number;
    span: number;
    first: number;
    total: number;
    layoutKey: string | null;
  } | null>(null);

  const last = useRef<PaneResize | null>(null);

  const to = (share: number): PaneResize => ({
    split: divider.split,
    before: divider.before,
    after: divider.after,
    share,
  });

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const area = e.currentTarget.parentElement?.getBoundingClientRect();
    if (e.button !== 0 || !area) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);

    start.current = {
      pos: row ? e.clientX : e.clientY,
      span: row ? area.width : area.height,
      first,
      total,
      layoutKey,
    };

    last.current = null;
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from || from.span <= 0 || from.layoutKey !== layoutKey) return;
    const moved = ((row ? e.clientX : e.clientY) - from.pos) / from.span;
    const min = Math.min(MIN_PANE / from.span, from.total / 2);

    const size = Math.min(Math.max(from.first + moved, min), from.total - min);
    const share = size / from.total;
    // Held against its limit, or moved along the line: nothing to lay out again.
    if (last.current?.share === share) return;

    last.current = to(share);
    onResize(last.current);
  };

  const end = (e: ReactPointerEvent<HTMLDivElement>) => {
    const from = start.current;
    if (!from) return;
    start.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
    onEnd(from.layoutKey === layoutKey ? last.current : null);
  };

  return (
    <div
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Resize panes"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round((first / total) * 100)}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onDoubleClick={() => onEnd(to(0.5))}
      onKeyDown={e => {
        const step = e.shiftKey ? 0.1 : 0.02;
        const back = row ? 'ArrowLeft' : 'ArrowUp';
        const forward = row ? 'ArrowRight' : 'ArrowDown';
        if (e.key !== back && e.key !== forward) return;
        e.preventDefault();
        const share = first / total + (e.key === back ? -step : step);
        onEnd(to(Math.min(Math.max(share, 0.1), 0.9)));
      }}
      style={
        row
          ? {
              left: pct(divider.at),
              top: pct(divider.from),
              height: pct(divider.length),
            }
          : {
              top: pct(divider.at),
              left: pct(divider.from),
              width: pct(divider.length),
            }
      }
      className={cn(
        'absolute z-20 touch-none outline-none select-none',
        'after:absolute after:bg-hairline-soft after:transition-colors hover:after:bg-hairline-strong focus-visible:after:bg-hairline-strong active:after:bg-hairline-strong',
        row
          ? 'w-[7px] -translate-x-1/2 cursor-col-resize after:inset-y-0 after:left-[3px] after:w-px'
          : 'h-[7px] -translate-y-1/2 cursor-row-resize after:inset-x-0 after:top-[3px] after:h-px',
      )}
    />
  );
}
