import {XIcon} from 'lucide-react';
import {
  type PointerEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import {createPortal} from 'react-dom';

import {useReducedMotion} from '@/lib/accessibility';
import {useLatest} from '@/lib/hooks';
import {useOverlayBackStep} from '@/lib/use-back-steps';
import {cn} from '@/lib/utils';

const DISMISS_DISTANCE_PX = 88;
const DISMISS_VELOCITY_PX_MS = 0.55;
const EXIT_MS = 180;

/**
 * Full-width bottom sheet for mobile overlays (Git, Workspace tools, Bot panel,
 * Memory topics). Supports enter/exit transitions, swipe-to-dismiss on the
 * handle/header, body scroll lock, focus restoration, and staying above the
 * on-screen keyboard.
 */
export function MobileSheet({
  open,
  onClose,
  title,
  subtitle,
  headerRight,
  tall = false,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  subtitle?: ReactNode;
  headerRight?: ReactNode;
  tall?: boolean;
  children: ReactNode;
}): ReactNode {
  const titleId = useId();
  const close = useLatest(onClose);
  useOverlayBackStep(open, onClose);
  const reduced = useReducedMotion();
  const [rendered, setRendered] = useState(open);
  const [visible, setVisible] = useState(false);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  // The part of the screen the keyboard leaves free; null where the browser can't tell or the page is zoomed in.
  const [viewport, setViewport] = useState<{
    top: number;
    height: number;
  } | null>(null);

  const sheetRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<{
    y: number;
    time: number;
    pointerId: number;
  } | null>(null);

  const previousFocusRef = useRef<HTMLElement | null>(null);

  if (open && !rendered) {
    setRendered(true);
  }

  // Mount/unmount lifecycle for enter & exit transitions.
  useEffect(() => {
    if (open) {
      const raf = requestAnimationFrame(() => setVisible(true));

      return () => cancelAnimationFrame(raf);
    }

    const raf = requestAnimationFrame(() => {
      setVisible(false);
      setDragY(0);
      setDragging(false);
    });

    const timer = window.setTimeout(
      () => setRendered(false),
      reduced ? 0 : EXIT_MS,
    );

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [open, reduced]);

  // Escape key, body scroll lock, focus management, and visualViewport tracking.
  useEffect(() => {
    if (!open) return;

    previousFocusRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    // The sheet is a portal. Keep the page behind it out of the tab order.
    const root = document.getElementById('root');
    const wasInert = root?.inert ?? false;
    if (root) root.inert = true;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        close.current();
      }
    };

    window.addEventListener('keydown', onKey, true);

    const vv = window.visualViewport;

    const syncViewport = () => {
      if (!vv) return;
      const top = Math.round(vv.offsetTop);
      const height = Math.round(vv.height);

      setViewport(prev => {
        if (vv.scale > 1.01) return null;

        return prev?.top === top && prev.height === height
          ? prev
          : {top, height};
      });
    };

    syncViewport();
    vv?.addEventListener('resize', syncViewport);
    vv?.addEventListener('scroll', syncViewport);

    // Move focus into the dialog if it isn't already inside.
    const focusTimer = window.setTimeout(() => {
      const el = sheetRef.current;

      if (el && !el.contains(document.activeElement)) {
        el.focus({preventScroll: true});
      }
    }, 20);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKey, true);
      vv?.removeEventListener('resize', syncViewport);
      vv?.removeEventListener('scroll', syncViewport);
      if (root) root.inert = wasInert;
      document.body.style.overflow = prevOverflow;
      previousFocusRef.current?.focus?.({preventScroll: true});
    };
  }, [open, close]);

  const onDragStart = (e: PointerEvent<HTMLDivElement>) => {
    // Ignore taps on interactive buttons inside the header.
    if ((e.target as HTMLElement).closest('button, a, input, select')) return;
    dragStartRef.current = {
      y: e.clientY,
      time: performance.now(),
      pointerId: e.pointerId,
    };

    setDragging(true);
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onDragMove = (e: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const delta = Math.max(0, e.clientY - start.y);
    setDragY(delta);
  };

  const onDragEnd = (e: PointerEvent<HTMLDivElement>) => {
    const start = dragStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    dragStartRef.current = null;
    setDragging(false);

    const delta = Math.max(0, e.clientY - start.y);
    const dt = Math.max(1, performance.now() - start.time);
    const velocity = delta / dt;

    if (delta >= DISMISS_DISTANCE_PX || velocity >= DISMISS_VELOCITY_PX_MS) {
      onClose();
    } else {
      setDragY(0);
    }
  };

  if (!rendered) return null;

  const heightStyle = viewport
    ? {
        maxHeight: `${Math.round(viewport.height * (tall ? 0.9 : 0.82))}px`,
        ...(tall ? {height: `${Math.round(viewport.height * 0.9)}px`} : {}),
      }
    : undefined;

  const translateStyle =
    dragY > 0
      ? {transform: `translateY(${dragY}px)`}
      : visible
        ? {transform: 'translateY(0)'}
        : {transform: 'translateY(100%)'};

  return createPortal(
    <div
      inert={!open}
      style={viewport ? {...viewport, bottom: 'auto'} : undefined}
      className="fixed inset-0 z-50 flex flex-col justify-end"
    >
      <div
        aria-hidden
        onClick={onClose}
        className={cn(
          'fixed inset-0 bg-overlay backdrop-blur-[2px] transition-opacity duration-180',
          visible ? 'opacity-100' : 'opacity-0',
        )}
      />
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        style={{...heightStyle, ...translateStyle}}
        className={cn(
          'relative z-10 flex w-full flex-col overflow-hidden rounded-t-[20px] border-t border-hairline bg-surface shadow-(--shadow-lg) outline-none pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]',
          !dragging && 'transition-transform duration-200 ease-out',
          !viewport && (tall ? 'h-[88dvh]' : 'max-h-[82dvh]'),
        )}
      >
        {/* Drag handle + swipeable header */}
        <div
          onPointerDown={onDragStart}
          onPointerMove={onDragMove}
          onPointerUp={onDragEnd}
          onPointerCancel={onDragEnd}
          className="shrink-0 touch-none select-none"
        >
          <div className="flex justify-center pt-2.5 pb-1">
            <span className="h-[4px] w-10 rounded-full bg-hairline" />
          </div>

          <div className="flex items-center gap-2 border-b border-hairline-soft px-4 pt-1 pb-3">
            <div className="min-w-0 flex-1">
              <div
                id={titleId}
                className="truncate text-[15px] font-semibold tracking-[-0.01em] text-ink"
              >
                {title}
              </div>
              {subtitle && (
                <div className="mt-0.5 truncate text-[12px] text-muted-ink">
                  {subtitle}
                </div>
              )}
            </div>
            {headerRight}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="flex size-9 shrink-0 items-center justify-center rounded-full bg-floor text-muted-ink transition-colors hover:bg-floor-hover hover:text-ink"
            >
              <XIcon size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}
