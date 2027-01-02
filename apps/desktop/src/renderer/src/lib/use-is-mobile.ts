import {useSyncExternalStore} from 'react';

/** Anything narrower than a tablet (<768px) uses the dedicated mobile shell. */
const NARROW_QUERY = '(max-width: 767px)';
const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';

/** Where Android draws the line between phones and tablets: the screen's shorter side. */
const TABLET_MIN_SIDE = 600;

/**
 * A phone, however it's held. Goes by the screen rather than the window, whose height shrinks on some browsers while
 * the keyboard is up: a tablet would turn into a phone as soon as someone typed.
 */
export const isPhoneScreen = (
  touch: boolean,
  screen: {width: number; height: number},
): boolean => touch && Math.min(screen.width, screen.height) < TABLET_MIN_SIDE;

const canMatch = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function';

const matchesPhone = () =>
  canMatch() &&
  isPhoneScreen(window.matchMedia(TOUCH_QUERY).matches, window.screen);

const matchesMobile = () =>
  canMatch() && (window.matchMedia(NARROW_QUERY).matches || matchesPhone());

/** Marks the root on a phone, so the `max-md` styles (styles/theme.css) apply when it's on its side too. */
const markPhone = () =>
  document.documentElement.toggleAttribute('data-phone', matchesPhone());

function subscribe(onChange: () => void) {
  if (!canMatch()) return () => {};
  const queries = [NARROW_QUERY, TOUCH_QUERY].map(q => window.matchMedia(q));
  for (const q of queries) q.addEventListener('change', onChange);
  // Opening a foldable changes the screen without always crossing a query.
  window.addEventListener('resize', onChange);

  return () => {
    for (const q of queries) q.removeEventListener('change', onChange);
    window.removeEventListener('resize', onChange);
  };
}

if (canMatch()) {
  markPhone();
  subscribe(markPhone);
}

/** True where the phone layout is used: a narrow window, or a phone held either way. */
export function useIsMobile(): boolean {
  return useSyncExternalStore(subscribe, matchesMobile, () => false);
}
