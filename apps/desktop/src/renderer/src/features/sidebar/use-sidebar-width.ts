import {useCallback, useEffect, useState, useSyncExternalStore} from 'react';

const WIDTH_KEY = 'rokura.sidebar.width';
/** The default width is also the narrowest: the sidebar's rows are laid out for it. The right-hand panel shares these limits, so both sides match. */
export const SIDEBAR_MIN_WIDTH = 250;
export const SIDEBAR_MAX_WIDTH = 640;

const clamp = (w: number, min: number, max: number) =>
  Math.round(Math.min(max, Math.max(min, w)));

/** The narrowest the page beside the rail and the sidebar gets before the sidebar gives way. */
export const PAGE_MIN_WIDTH = 320;

/** The sidebar width to draw: the stored width, narrowed so the rail, the sidebar and the page fit the window. */
export const fitSidebarWidth = (
  width: number,
  windowWidth: number,
  railWidth: number,
) =>
  Math.max(
    SIDEBAR_MIN_WIDTH,
    Math.min(width, windowWidth - railWidth - PAGE_MIN_WIDTH),
  );

const subscribeToResize = (onResize: () => void) => {
  window.addEventListener('resize', onResize);

  return () => window.removeEventListener('resize', onResize);
};

/**
 * What `fit` makes of the window's inner width, worked out again as the window resizes. The component re-renders when
 * that result changes, not on every frame of a resize.
 */
export const useWindowWidth = <T>(fit: (width: number) => T): T =>
  useSyncExternalStore(subscribeToResize, () => fit(window.innerWidth));

/** The same for the window's inner height. */
export const useWindowHeight = <T>(fit: (height: number) => T): T =>
  useSyncExternalStore(subscribeToResize, () => fit(window.innerHeight));

/** The sidebar's width, kept in localStorage, and whether the user is dragging it right now. Another side panel passes its own key and limits. */
export function useSidebarWidth({
  key = WIDTH_KEY,
  min = SIDEBAR_MIN_WIDTH,
  max = SIDEBAR_MAX_WIDTH,
} = {}) {
  const [width, setWidth] = useState(() => {
    const saved = Number(localStorage.getItem(key));

    return Number.isFinite(saved) && saved > 0 ? clamp(saved, min, max) : min;
  });

  const [resizing, setResizing] = useState(false);

  useEffect(() => {
    if (resizing) return;
    if (width === min) localStorage.removeItem(key);
    else localStorage.setItem(key, String(width));
  }, [width, resizing, key, min]);

  return {
    width,
    resizing,
    setResizing,
    setWidth: useCallback(
      (w: number) => setWidth(clamp(w, min, max)),
      [min, max],
    ),
  };
}
