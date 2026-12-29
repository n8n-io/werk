import {
  COMMENT_FRAME_SOURCE,
  type CommentAnchor,
  type CommentFrameMessage,
  type CommentThread,
  isUnsent,
} from '@n8n-werk/protocol/host-api/comments';
import {
  isPreviewMessageSource,
  type PreviewMessage,
} from '@n8n-werk/protocol/host-api/preview';
import {cn} from 'cn';
import {
  type CSSProperties,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {COMMENT_BOX} from '@/features/comments';

import {AGENT_NAME} from './comment-store';
import {Composer, ThreadView} from './comment-thread';
import type {Place, Progress} from './use-page-comments';

/** The page's frame: the layer is drawn beside it, in the same box. */
const frameOf = (layer: HTMLElement | null) =>
  layer?.parentElement?.querySelector('iframe') ?? null;

/** A message to the page, without its source mark. */
type FrameMessage = CommentFrameMessage extends infer M
  ? M extends CommentFrameMessage
    ? Omit<M, 'source'>
    : never
  : never;

/** Sends a message down to the page in the layer's frame. */
function post(layer: HTMLElement | null, msg: FrameMessage) {
  frameOf(layer)?.contentWindow?.postMessage(
    {source: COMMENT_FRAME_SOURCE, ...msg},
    '*',
  );
}

const DRAFT_ID = 'draft';
/** As wide as Loop's other comment boxes. */
const POPOVER_WIDTH = 360;

/** How far the popover's top sits above its pin's tip. */
const POPOVER_LIFT = 36;

/**
 * Where the popover goes beside a pin at `pin` (layer px), in a layer `box` big: right of the pin unless that runs
 * off, and downward from the top half, upward from the bottom half, so its box for writing stays in view.
 */
function placePopover(
  pin: {left: number; top: number},
  box: {width: number; height: number},
): {style: CSSProperties; origin: string} {
  const pad = 8;
  const width = Math.min(POPOVER_WIDTH, Math.max(240, box.width - pad * 2));
  const right = pin.left + 22 + width <= box.width - pad;
  const rawLeft = right ? pin.left + 22 : pin.left - width - 12;
  const left = Math.min(
    Math.max(pad, box.width - width - pad),
    Math.max(pad, rawLeft),
  );

  const up = pin.top > box.height / 2;
  const style: CSSProperties = {
    left,
    width,
    ...(up
      ? {bottom: Math.max(pad, box.height - pin.top - 8)}
      : {top: Math.max(pad, pin.top - POPOVER_LIFT)}),
  };

  return {
    style,
    origin: `${right ? '0' : '100%'} ${up ? '100%' : `${POPOVER_LIFT}px`}`,
  };
}

const PIN_SHAPE =
  'absolute grid size-7 -translate-y-full place-items-center rounded-[50%_50%_50%_4px] type-caption font-semibold tabular-nums shadow-(--shadow-md) ring-[1.5px]';

/** The dot on a pin: the agent works on it (pulses), it waits for the user or the agent, or the agent replied. */
function PinDot({t, progress}: {t: CommentThread; progress: Progress | null}) {
  if (progress === 'working')
    return (
      <span
        title={`${AGENT_NAME} is working on it`}
        className="absolute -top-1 -right-1 size-3"
      >
        <span className="absolute inset-0 animate-ping rounded-full bg-cta" />
        <span className="relative block size-3 rounded-full bg-cta ring-2 ring-canvas" />
      </span>
    );

  if (t.status !== 'open') return null;
  const waits = progress === 'waiting' || isUnsent(t);
  if (!waits && t.messages.at(-1)?.author !== 'agent') return null;

  return (
    <span
      className={cn(
        'absolute -top-1 -right-1 size-3 rounded-full ring-2 ring-canvas',
        waits ? 'bg-warning-ink' : 'bg-cta',
      )}
    />
  );
}

/**
 * Pins over a page's frame, and the open thread or the new comment beside its pin. Tells the page whether comment
 * mode is on and which pins to place, and hears back where they are and where the user clicked. A posted comment
 * folds back into its pin.
 */
export function CommentLayer({
  scale,
  width,
  height,
  commenting,
  showResolved = false,
  threads,
  draft,
  activeId,
  progress,
  reveal,
  onPick,
  onPlaces,
  onActive,
  onCancelDraft,
  onAdd,
  onReply,
  onStatus,
  onDelete,
}: {
  scale: number;
  /** The page's viewport, in its own px. */
  width: number;
  height: number;
  commenting: boolean;
  showResolved?: boolean;
  threads: CommentThread[];
  /** Where the new comment goes, while it's written. */
  draft: CommentAnchor | null;
  activeId: string | null;
  progress: (t: CommentThread) => Progress | null;
  /** A pin to scroll into view; a new object asks again. */
  reveal: {id: string} | null;
  onPick: (anchor: CommentAnchor) => void;
  onPlaces: (places: Map<string, Place>) => void;
  onActive: (id: string | null) => void;
  onCancelDraft: () => void;
  onAdd: (text: string, sendNow: boolean) => void;
  onReply: (t: CommentThread, text: string, sendNow: boolean) => void;
  onStatus: (t: CommentThread, status: 'open' | 'resolved') => void;
  onDelete: (t: CommentThread) => void;
}) {
  const [places, setPlaces] = useState<Map<string, Place>>(new Map());
  const pins = threads.map(t => ({id: t.id, anchor: t.anchor}));
  if (draft) pins.push({id: DRAFT_ID, anchor: draft});
  const pinsKey = JSON.stringify(pins);

  const root = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // The popover just posted, folding back into its pin.
  const [leaving, setLeaving] = useState<CSSProperties | null>(null);

  const latest = useRef({commenting, pinsKey, onPick, onPlaces});
  useLayoutEffect(() => {
    latest.current = {commenting, pinsKey, onPick, onPlaces};
  });

  useEffect(() => {
    post(root.current, {type: 'mode', on: commenting});
  }, [commenting]);

  useEffect(() => {
    post(root.current, {type: 'pins', pins: JSON.parse(pinsKey)});
  }, [pinsKey]);

  useEffect(() => {
    if (reveal) post(root.current, {type: 'reveal', id: reveal.id});
  }, [reveal]);

  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const frame = frameOf(root.current);
      if (!frame || e.source !== frame.contentWindow) return;
      const msg = e.data as PreviewMessage;
      if (!isPreviewMessageSource(msg?.source)) return;

      if (msg.type === 'comment-pick') latest.current.onPick(msg.anchor);

      // The page has just loaded, so it gets the mode and the pins again.
      if (msg.type === 'comment-ready') {
        post(root.current, {type: 'mode', on: latest.current.commenting});
        post(root.current, {
          type: 'pins',
          pins: JSON.parse(latest.current.pinsKey),
        });

        return;
      }

      if (msg.type !== 'comment-places') return;

      const next = new Map(msg.places.map(p => [p.id, p] as const));
      setPlaces(next);
      latest.current.onPlaces(next);
    };

    window.addEventListener('message', onMessage);

    return () => window.removeEventListener('message', onMessage);
  }, []);

  /** A pin's tip in layer px, or null when its element is gone or scrolled out of the page's viewport. */
  const at = (id: string) => {
    const p = places.get(id);
    if (!p?.found || p.hidden) return null;
    if (p.x < -4 || p.y < -4 || p.x > width + 4 || p.y > height + 4)
      return null;

    return {left: p.x * scale, top: p.y * scale};
  };

  const active = draft ? undefined : threads.find(t => t.id === activeId);
  const openAt = at(draft ? DRAFT_ID : (active?.id ?? ''));
  const popover =
    openAt &&
    placePopover(openAt, {width: width * scale, height: height * scale});

  // Folds the open popover into its pin, so the page is free for the next comment.
  const collapse = () => {
    if (!popover || !dialog.current) return;
    setLeaving({
      ...popover.style,
      height: dialog.current.offsetHeight,
      transformOrigin: popover.origin,
    });
  };

  return (
    <div ref={root} className="pointer-events-none absolute inset-0 z-20">
      {threads.map(t => {
        if (t.status === 'resolved' && !showResolved && activeId !== t.id)
          return null;
        const pos = at(t.id);
        if (!pos) return null;

        return (
          <button
            key={t.id}
            type="button"
            aria-label={`Comment #${t.n}`}
            onClick={() => {
              onCancelDraft();
              onActive(activeId === t.id ? null : t.id);
            }}
            className={cn(
              PIN_SHAPE,
              'pointer-events-auto animate-[comment-pin-in_220ms_var(--ease-out)] transition-all [transform-origin:0_100%] hover:scale-110',
              t.status === 'resolved'
                ? 'bg-surface-strong/80 text-muted-soft ring-hairline'
                : activeId === t.id
                  ? 'scale-110 bg-surface-card text-success-ink ring-success-ink/60'
                  : 'bg-surface-strong text-ink ring-hairline-strong hover:text-success-ink hover:ring-success-ink/50',
            )}
            style={pos}
          >
            {t.n}
            <PinDot t={t} progress={progress(t)} />
          </button>
        );
      })}

      {draft && openAt && (
        <span
          aria-hidden
          className={cn(PIN_SHAPE, 'bg-cta text-on-cta ring-canvas')}
          style={openAt}
        >
          +
        </span>
      )}

      {popover && (draft || active) && (
        <div
          ref={dialog}
          role="dialog"
          aria-label={active ? `Comment #${active.n}` : 'New comment'}
          className={cn(
            'pointer-events-auto absolute animate-[rise-in_160ms_var(--ease-out)] overflow-hidden',
            active
              ? 'rounded-[16px] border border-hairline bg-surface-card shadow-(--shadow-md)'
              : COMMENT_BOX,
          )}
          style={popover.style}
        >
          {active ? (
            <ThreadView
              t={active}
              found
              progress={progress(active)}
              onReply={(text, now) => {
                collapse();
                onActive(null);
                onReply(active, text, now);
              }}
              onStatus={s => onStatus(active, s)}
              onDelete={() => onDelete(active)}
              onClose={() => onActive(null)}
            />
          ) : (
            <Composer
              isNew
              onSubmit={(text, now) => {
                collapse();
                onAdd(text, now);
              }}
              onCancel={onCancelDraft}
            />
          )}
        </div>
      )}

      {leaving && (
        <div
          aria-hidden
          className="absolute animate-[comment-collapse_200ms_ease-in_forwards] rounded-[16px] border border-hairline bg-surface shadow-(--shadow-md)"
          style={leaving}
          onAnimationEnd={() => setLeaving(null)}
        />
      )}
    </div>
  );
}
