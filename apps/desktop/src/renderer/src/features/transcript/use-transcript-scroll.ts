import {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';

import {scrollBehavior} from '../../lib/motion';

/** Where the reader was in a thread they scrolled up in: a turn by its index (and segment key), and how far its top was below the view's. */
/** Extra turns kept above a saved scroll place so scrolling slightly up doesn't trigger an immediate load. */
export const KEEP_PLACE_BUFFER = 2;

export interface Place {
  turn: number;
  key?: string;
  offset: number;
  /** Visible item inside the turn (e.g. an activity row in an expanded Worked block) for sub-turn anchoring. */
  itemKey?: string;
  itemOffset?: number;
}

/** Snapshot taken before fetching an earlier page of events from the host, so layout can compensate scrollTop. */
export interface PrependSnapshot {
  threadId: string | null;
  prevCount: number;
  prevItemCount: number;
  prevFirstItemId: string | undefined;
}

/**
 * Whether earlier items were prepended at the front of the transcript since `pending` was captured.
 * Checks the leading item id rather than segment count alone, so prepending into a split leading turn
 * still compensates scrollTop, while new items appended at the end mid-fetch do not consume it early.
 */
export function didPrepend(
  pending: PrependSnapshot | null,
  threadId: string | null,
  itemCount: number,
  firstItemId: string | undefined,
): boolean {
  if (!pending || pending.threadId !== threadId) return false;

  return (
    itemCount > pending.prevItemCount && firstItemId !== pending.prevFirstItemId
  );
}

/** Where each thread was left, for this session; threads left at the end aren't here and open at the end. */
export const places = new Map<string, Place>();

export function turnElByKey(
  endEl: HTMLElement | null,
  key: string | undefined,
): HTMLElement | null {
  const parent = endEl?.parentElement;
  if (!parent || !key) return null;

  return (
    parent.querySelector<HTMLElement>(
      `:scope > [data-turn-key="${CSS.escape(key)}"]`,
    ) ?? null
  );
}

export function scrollItemEl(
  endEl: HTMLElement | null,
  itemKey: string | undefined,
): HTMLElement | null {
  const parent = endEl?.parentElement;
  if (!parent || !itemKey) return null;

  return (
    parent.querySelector<HTMLElement>(
      `[data-scroll-item="${CSS.escape(itemKey)}"]`,
    ) ?? null
  );
}

export function turnEl(
  endEl: HTMLElement | null,
  turn: number,
  key?: string,
): HTMLElement | null {
  const byKey = turnElByKey(endEl, key);
  if (byKey) return byKey;

  const parent = endEl?.parentElement;
  if (!parent) return null;

  return (
    parent.querySelector<HTMLElement>(`:scope > [data-turn="${turn}"]`) ?? null
  );
}

export function viewTop(scroller: Element): number {
  return scroller === document.scrollingElement
    ? 0
    : scroller.getBoundingClientRect().top;
}

function firstVisibleScrollItem(
  row: HTMLElement,
  top: number,
): {itemKey: string; itemOffset: number} | null {
  const items = Array.from(
    row.querySelectorAll<HTMLElement>('[data-scroll-item]'),
  );

  let match: {el: HTMLElement; top: number} | null = null;

  for (const item of items) {
    const box = item.getBoundingClientRect();
    if (box.height <= 0 || box.bottom <= top) continue;

    // Prefer an innermost visible item (e.g. a tool row inside an activity group) over its wrapper,
    // since an outer activity group's id comes from its first tool and changes when earlier tools prepend.
    if (match && !match.el.contains(item)) break;
    match = {el: item, top: box.top};
  }

  return match?.el.dataset.scrollItem
    ? {itemKey: match.el.dataset.scrollItem, itemOffset: match.top - top}
    : null;
}

export function firstVisibleTurn(
  endEl: HTMLElement | null,
  scroller: Element,
): Place | null {
  const top = viewTop(scroller);
  const rows = Array.from(
    endEl?.parentElement?.querySelectorAll<HTMLElement>(
      ':scope > [data-turn]',
    ) ?? [],
  );

  for (const row of rows) {
    const box = row.getBoundingClientRect();
    if (box.bottom <= top) continue;

    const item = firstVisibleScrollItem(row, top);

    return {
      turn: Number(row.dataset.turn),
      key: row.dataset.turnKey,
      offset: box.top - top,
      ...item,
    };
  }

  return null;
}

/**
 * Puts the reader back where they were reading when they come back to a thread they had scrolled up in, instead of at
 * its end. Turns are found by index, which stays the same as later turns are added.
 */
export function useKeepPlace(
  end: React.RefObject<HTMLElement | null>,
  follow: FollowEnd,
  threadId: string | null,
  turns: number,
  omittedTurns: number,
  setShown: React.Dispatch<React.SetStateAction<number>>,
  getAnchor: () => Place | null,
  setAnchor: (place: Place | null) => void,
  onRestored: (place: Place) => void,
): void {
  const pending = useRef<Place | null>(null);
  const shownId = useRef(threadId);
  useLayoutEffect(() => {
    shownId.current = threadId;
  });

  const restoredFor = useRef<string | null>(null);

  // Opening a thread (or receiving turns for an uncached one): render down from the saved turn plus a small buffer,
  // and hold off following its end until it's restored.
  useLayoutEffect(() => {
    const switched = restoredFor.current !== threadId;

    if (switched) {
      restoredFor.current = threadId;
      pending.current = null;
      const saved = threadId ? places.get(threadId) : undefined;
      if (!saved) return;

      if (turns === 0) {
        // Uncached thread still loading: hold following until turns arrive.
        follow.hold();
        pending.current = saved;

        return;
      }

      const localSaved = saved.turn - omittedTurns;

      if (localSaved < 0 || localSaved >= turns) {
        if (localSaved >= turns && threadId) places.delete(threadId);

        return;
      }

      follow.hold();
      pending.current = saved;
      setShown(n => Math.max(n, turns - localSaved + KEEP_PLACE_BUFFER));

      return;
    }

    // Turns just arrived for an uncached thread that had a saved place waiting.
    const want = pending.current;
    if (!want || turns === 0) return;

    const localWant = want.turn - omittedTurns;

    if (localWant < 0 || localWant >= turns) {
      pending.current = null;
      if (localWant >= turns && threadId) places.delete(threadId);
      follow.resume();

      return;
    }

    setShown(n => Math.max(n, turns - localWant + KEEP_PLACE_BUFFER));
  }, [threadId, turns, omittedTurns, follow, setShown]);

  // Once that turn is on screen, scroll it to where it was. Checked after each render until then.
  useLayoutEffect(() => {
    const want = pending.current;
    const scroller = follow.scroller();
    if (!want || !scroller || turns === 0) return;

    // User jumped to end or sent a message before the saved turn rendered: cancel pending restore.
    if (follow.following()) {
      pending.current = null;

      return;
    }

    const localWant = want.turn - omittedTurns;

    if (localWant < 0 || localWant >= turns) {
      pending.current = null;

      return;
    }

    const el = turnEl(end.current, want.turn, want.key);
    if (!el) return;
    pending.current = null;
    scroller.scrollTop +=
      el.getBoundingClientRect().top - viewTop(scroller) - want.offset;

    follow.sync();
    onRestored(firstVisibleTurn(end.current, scroller) ?? want);
  });

  // Track the live anchor on every scroll so an in-flight prepend transition never snaps back to a stale position,
  // and persist the place per thread at most once a frame; at the end, forget it.
  useEffect(() => {
    const scroller = follow.scroller();
    if (!scroller) return;
    const target: Element | Window =
      scroller === document.scrollingElement ? window : scroller;

    let frame = 0;
    let frameThread: string | null = null;

    const MAX_PLACES = 200;

    const save = () => {
      frame = 0;
      const id = shownId.current;
      // Ignore a rAF queued before a thread switch, or while restoring a saved place.
      if (!id || id !== frameThread || pending.current) return;

      if (follow.following()) {
        setAnchor(null);
        places.delete(id);

        return;
      }

      const visible = firstVisibleTurn(end.current, scroller);
      setAnchor(visible);

      if (!visible) return;
      places.delete(id);
      places.set(id, visible);

      if (places.size > MAX_PLACES) {
        const oldest = places.keys().next().value;
        if (oldest !== undefined) places.delete(oldest);
      }
    };

    const onScroll = () => {
      if (!frame) {
        frameThread = shownId.current;
        frame = requestAnimationFrame(save);
      }
    };

    target.addEventListener('scroll', onScroll, {passive: true});

    return () => {
      cancelAnimationFrame(frame);
      target.removeEventListener('scroll', onScroll);
    };
  }, [end, follow, getAnchor, setAnchor]);
}

/** Whether the transcript is following its end, and the element it scrolls in, once found. */
export interface FollowEnd {
  following: () => boolean;
  jumping: () => boolean;
  scroller: () => Element | null;
  /** The last recorded scrollHeight of the scroller. */
  lastHeight: () => number;
  /** Stops following, e.g. to put the reader back where they were reading. */
  hold: () => void;
  /** Resumes following when a pending restore turns out to be invalid. */
  resume: () => void;
  /** Records the scroller's current position after a programmatic scroll, and refreshes `away`. */
  sync: (knownHeight?: number) => void;
  /** Smoothly scrolls back to the bottom and resumes following. */
  jumpToEnd: () => void;
}

/** How close to the bottom, in pixels, still counts as reading the latest. */
const FOLLOW_SLACK = 32;
/** Distance from the bottom (px) before showing the jump-to-latest pill. */
const AWAY_THRESHOLD = 280;

/**
 * Keeps the transcript scrolled to its end as items arrive while the reader is at the bottom. It lets go once they
 * scroll up to read something, and follows again when they come back down or when `restart` changes.
 */
export function useFollowEnd(
  end: React.RefObject<HTMLElement | null>,
  restart: string,
  onAtEnd?: () => void,
  onJump?: () => void,
  onUnfollow?: (scroller: Element) => void,
): {follow: FollowEnd; away: boolean} {
  const following = useRef(true);
  const jumping = useRef(false);
  const scrollerRef = useRef<Element | null>(null);
  const [away, setAway] = useState(false);
  const awayRef = useRef(false);
  // Whether the reader has clicked or typed in the transcript since it was opened or they last sent. From then on,
  // what grows in it is something they opened (a "Worked for…" fold, a long message), which keeps its place.
  const touched = useRef(false);
  // Where the last scroll event left the view, to tell the reader scrolling up from rows growing under them.
  const lastTop = useRef(-Infinity);
  const lastHeight = useRef(0);
  const lastView = useRef(0);
  const atEnd = useRef(onAtEnd);
  const jumpCb = useRef(onJump);
  const unfollowCb = useRef(onUnfollow);
  useLayoutEffect(() => {
    atEnd.current = onAtEnd;
    jumpCb.current = onJump;
    unfollowCb.current = onUnfollow;
  });

  const updateAway = useCallback((scroller: Element) => {
    const distFromEnd =
      scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

    const isAway =
      !jumping.current &&
      distFromEnd > AWAY_THRESHOLD &&
      (!following.current || touched.current);

    if (isAway !== awayRef.current) {
      awayRef.current = isAway;
      setAway(isAway);
    }
  }, []);

  // Read from effects only; one stable object, so effects that take it don't re-run.
  const [follow] = useState<FollowEnd>(() => ({
    following: () => following.current,
    jumping: () => jumping.current,
    scroller: () => scrollerRef.current,
    lastHeight: () => lastHeight.current,
    hold: () => {
      following.current = false;
      jumping.current = false;
    },
    resume: () => {
      following.current = true;
    },
    sync: (knownHeight?: number) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const height = knownHeight ?? scroller.scrollHeight;
      lastHeight.current = height;
      lastView.current = scroller.clientHeight;

      // Record the actual clamped scrollTop (never scrollHeight) so the next scroll event doesn't look upward.
      lastTop.current = scroller.scrollTop;

      if (following.current && !touched.current) {
        if (awayRef.current) {
          awayRef.current = false;
          setAway(false);
        }

        return;
      }

      lastTop.current = scroller.scrollTop;
      updateAway(scroller);
    },
    jumpToEnd: () => {
      following.current = true;
      touched.current = false;
      jumping.current = true;

      if (awayRef.current) {
        awayRef.current = false;
        setAway(false);
      }

      jumpCb.current?.();
      const scroller = scrollerRef.current;

      if (scroller) {
        const dist =
          scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

        if (dist <= FOLLOW_SLACK) {
          jumping.current = false;
          atEnd.current?.();
        } else {
          scroller.scrollTo({
            top: scroller.scrollHeight,
            behavior: scrollBehavior(),
          });
        }
      } else {
        jumping.current = false;
        end.current?.scrollIntoView({block: 'end', behavior: scrollBehavior()});
        atEnd.current?.();
      }
    },
  }));

  // Before paint and before later layout effects, so one that puts the reader back somewhere can hold it after.
  useLayoutEffect(() => {
    following.current = true;
    touched.current = false;
    jumping.current = false;
    lastTop.current = -Infinity;
    lastHeight.current = 0;

    if (awayRef.current) {
      awayRef.current = false;
      setAway(false);
    }
  }, [restart]);

  // Found once, before the follow effect first scrolls, and before paint, so a reader put back somewhere has it.
  useLayoutEffect(() => {
    let el = end.current?.parentElement ?? null;
    while (el && !/auto|scroll|overlay/.test(getComputedStyle(el).overflowY))
      el = el.parentElement;
    const scroller = el ?? document.scrollingElement;
    scrollerRef.current = scroller;
    if (!scroller) return;
    const target: HTMLElement | Window = el ?? window;

    // Only the reader moving up lets go. Away from the end without having moved up means rows grew below the view (a
    // page sizing itself, earlier turns rendering in), which isn't the reader leaving; letting go then would also save
    // that spot as where they were reading, and the thread would open there next time. A shrink in height (e.g. a
    // "Worked for…" fold collapsing) clamps scrollTop down by the shrink amount and is not the reader scrolling up; so
    // does the view growing, when a bar above the composer goes.
    const onScroll = () => {
      const top = scroller.scrollTop;
      const height = scroller.scrollHeight;
      const view = scroller.clientHeight;
      const shrink =
        Math.max(0, lastHeight.current - height) +
        Math.max(0, view - (lastView.current || view));

      const up = top < lastTop.current - shrink;

      lastTop.current = top;
      lastHeight.current = height;
      lastView.current = view;
      const distFromEnd = height - top - scroller.clientHeight;

      if (up && !jumping.current) {
        if (following.current) {
          following.current = false;
          unfollowCb.current?.(scroller);
        }
      } else if (distFromEnd <= FOLLOW_SLACK) {
        following.current = true;
        touched.current = false;
        jumping.current = false;
        atEnd.current?.();
      } else if (jumping.current) {
        // Let an active smooth jump-to-end finish without snapping or cancelling it.
      } else if (following.current && !touched.current) {
        scroller.scrollTop = height;
      }

      updateAway(scroller);
    };

    const onScrollEnd = () => {
      if (!jumping.current) return;
      jumping.current = false;

      if (following.current) {
        scroller.scrollTop = scroller.scrollHeight;
        lastTop.current = scroller.scrollTop;
        lastHeight.current = scroller.scrollHeight;
        atEnd.current?.();
      }

      updateAway(scroller);
    };

    // A wheel up lets go at once, before an item arriving in the same frame can pull the reader back down.
    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) {
        const wasFollowing = following.current;
        jumping.current = false;
        following.current = false;
        if (wasFollowing) unfollowCb.current?.(scroller);
      }
    };

    target.addEventListener('scroll', onScroll, {passive: true});
    target.addEventListener('scrollend', onScrollEnd, {passive: true});
    target.addEventListener('wheel', onWheel as EventListener, {
      passive: true,
    });

    // Rows that size themselves after they render (inline pages, diffs, images) grow the transcript after it was
    // scrolled to its end, leaving a just-opened thread somewhere in the middle. Follow them down too.
    const content = end.current?.parentElement;

    const onTouch = () => {
      touched.current = true;

      if (jumping.current) {
        jumping.current = false;
        following.current = false;
        unfollowCb.current?.(scroller);
      }
    };

    const resized = new ResizeObserver(() => {
      if (following.current && !touched.current && !jumping.current) {
        scroller.scrollTop = scroller.scrollHeight;
      }

      lastTop.current = scroller.scrollTop;
      lastHeight.current = scroller.scrollHeight;
      updateAway(scroller);
    });

    // On the scroller rather than the content, so dragging its scrollbar counts too.
    target.addEventListener('pointerdown', onTouch, {passive: true});
    target.addEventListener('keydown', onTouch, {passive: true});
    if (content) resized.observe(content);
    resized.observe(scroller);

    return () => {
      target.removeEventListener('scroll', onScroll);
      target.removeEventListener('scrollend', onScrollEnd);
      target.removeEventListener('wheel', onWheel as EventListener);
      target.removeEventListener('pointerdown', onTouch);
      target.removeEventListener('keydown', onTouch);
      resized.disconnect();
    };
  }, [end, updateAway]);

  return {follow, away};
}
