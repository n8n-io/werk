/**
 * Pure geometry for the quote pill and comment box: clips a selection's rect against its scroll containers and the
 * viewport so detached, hidden, or scrolled-off selections never leave floating UI stuck in a corner.
 */

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface ClipBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const PILL_GAP = 8;
const BOX_GAP = 8;
const MARGIN_X = 12;
const MARGIN_Y = 8;

const CLIP_OVERFLOW = /^(hidden|auto|scroll|clip)$/;

export const PILL_SIZE = {width: 328, height: 36};
export const COMMENT_BOX_SIZE = {width: 360, height: 220};

/** Intersects a box with a single clip boundary; null when nothing remains visible. */
export function clipBox(rect: Box, bounds: ClipBox): Box | null {
  const left = Math.max(rect.left, bounds.left);
  const right = Math.min(rect.right, bounds.right);
  const top = Math.max(rect.top, bounds.top);
  const bottom = Math.min(rect.bottom, bounds.bottom);
  if (right <= left || bottom <= top) return null;

  return {left, top, right, bottom, width: right - left, height: bottom - top};
}

/**
 * The portion of a selection's rect that is actually on screen inside its clipping ancestors and the viewport.
 * Null when the rect is empty (detached/hidden element) or completely scrolled out of view.
 */
/** The visible bounds formed by intersecting the viewport with all clipping ancestors. */
export function visibleBounds(
  clips: readonly ClipBox[],
  viewport: Viewport,
): Box | null {
  let cur: Box | null = {
    left: 0,
    top: 0,
    right: viewport.width,
    bottom: viewport.height,
    width: viewport.width,
    height: viewport.height,
  };

  for (const bounds of clips) {
    if (!cur) return null;
    cur = clipBox(cur, bounds);
  }

  return cur;
}

/**
 * The portion of a selection's rect that is actually on screen inside its clipping ancestors and the viewport.
 * Null when the rect is empty (detached/hidden element) or completely scrolled out of view.
 */
export function visibleRect(
  raw: Box,
  clips: readonly ClipBox[],
  viewport: Viewport,
): Box | null {
  if (raw.width <= 0 || raw.height <= 0) return null;
  const bounds = visibleBounds(clips, viewport);

  return bounds ? clipBox(raw, bounds) : null;
}

/** Collects overflow-clipping ancestors above `node`, clipping only along axes that actually clip. */
export function clippingAncestors(node: Node | null | undefined): ClipBox[] {
  const out: ClipBox[] = [];
  let el = node instanceof Element ? node : (node?.parentElement ?? null);

  while (el && el !== document.body && el !== document.documentElement) {
    const style = getComputedStyle(el);
    const clipsX = CLIP_OVERFLOW.test(style.overflowX);
    const clipsY = CLIP_OVERFLOW.test(style.overflowY);

    if (clipsX || clipsY) {
      const r = el.getBoundingClientRect();
      out.push({
        left: clipsX ? r.left : -Infinity,
        right: clipsX ? r.right : Infinity,
        top: clipsY ? r.top : -Infinity,
        bottom: clipsY ? r.bottom : Infinity,
      });
    }

    el = el.parentElement;
  }

  return out;
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(value, max));

const clampX = (x: number, width: number, viewportWidth: number) =>
  clamp(x, MARGIN_X, Math.max(MARGIN_X, viewportWidth - width - MARGIN_X));

/**
 * Places the selection pill centered above the visible selection, flipping below when near the top of the viewport,
 * and clamping inside the viewport if the selection spans the full height.
 */
export function placePill(
  rect: Box,
  viewport: Viewport,
  size = PILL_SIZE,
  bounds?: Box | null,
): {left: number; top: number} {
  const left = clampX(
    rect.left + rect.width / 2 - size.width / 2,
    size.width,
    viewport.width,
  );

  const topBound = Math.max(MARGIN_Y, (bounds?.top ?? 0) + MARGIN_Y);
  const bottomBound = Math.min(
    viewport.height - MARGIN_Y,
    (bounds?.bottom ?? viewport.height) - MARGIN_Y,
  );

  const aboveTop = rect.top - size.height - PILL_GAP;
  if (aboveTop >= topBound) return {left, top: aboveTop};

  const belowTop = rect.bottom + PILL_GAP;
  if (belowTop + size.height <= bottomBound) return {left, top: belowTop};

  if (aboveTop >= MARGIN_Y) return {left, top: aboveTop};
  if (belowTop + size.height <= viewport.height - MARGIN_Y)
    return {left, top: belowTop};

  return {
    left,
    top: clamp(
      aboveTop,
      MARGIN_Y,
      Math.max(MARGIN_Y, viewport.height - size.height - MARGIN_Y),
    ),
  };
}

/**
 * Places the inline comment box below the selection when it fits, above otherwise, and clamped inside the viewport
 * when the selection fills it.
 */
export function placeCommentBox(
  rect: Box,
  viewport: Viewport,
  size = COMMENT_BOX_SIZE,
  bounds?: Box | null,
): {left: number; top?: number; bottom?: number} {
  const left = clampX(rect.left, size.width, viewport.width);
  const topBound = Math.max(MARGIN_Y, (bounds?.top ?? 0) + MARGIN_Y);
  const bottomBound = Math.min(
    viewport.height - MARGIN_Y,
    (bounds?.bottom ?? viewport.height) - MARGIN_Y,
  );

  if (rect.bottom + BOX_GAP + size.height <= bottomBound)
    return {left, top: Math.max(MARGIN_Y, rect.bottom + BOX_GAP)};

  if (rect.top - BOX_GAP - size.height >= topBound)
    return {
      left,
      bottom: Math.max(MARGIN_Y, viewport.height - rect.top + BOX_GAP),
    };

  if (rect.bottom + BOX_GAP + size.height <= viewport.height - MARGIN_Y)
    return {left, top: Math.max(MARGIN_Y, rect.bottom + BOX_GAP)};

  if (rect.top - BOX_GAP - size.height >= MARGIN_Y)
    return {
      left,
      bottom: Math.max(MARGIN_Y, viewport.height - rect.top + BOX_GAP),
    };

  return {left, top: MARGIN_Y};
}
