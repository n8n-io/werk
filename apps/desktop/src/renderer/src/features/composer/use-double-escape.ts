import {type RefObject, useEffect, useState} from 'react';

import {createDoublePress, DOUBLE_PRESS_MS} from '@/lib/double-press';
import {COMPOSER_INPUT, isEscapeTaken, PANE_CONTENT} from '@/lib/focus';
import {useLatest} from '@/lib/hooks';
import {isShortcut} from '@/lib/shortcuts';
import {isShortcutsCaptureActive} from '@/lib/shortcuts-capture';

/**
 * Escape pressed twice stops the agent while it's working. Returns whether a second press would stop it now, for a
 * hint.
 */
export function useDoubleEscape({
  box,
  running,
  onStop,
}: {
  /** The composer's box: keys count only while it's on screen, and not from another pane. */
  box: RefObject<HTMLElement | null>;
  running: boolean;
  onStop: () => void;
}): boolean {
  const [armed, setArmed] = useState(false);
  const latest = useLatest({running, onStop});

  useEffect(() => {
    const presses = createDoublePress();
    let hintTimer: number | undefined;
    let settleTimer: number | undefined;
    // An Escape that nothing was open for when it was pressed.
    let free: KeyboardEvent | null = null;

    const disarm = () => {
      presses.reset();
      window.clearTimeout(hintTimer);
      setArmed(false);
    };

    const isOurs = (e: KeyboardEvent): boolean => {
      if (!box.current?.getClientRects().length) return false;
      const target = e.target instanceof Element ? e.target : null;
      const from = target?.closest(PANE_CONTENT);
      if (from && from !== box.current.closest(PANE_CONTENT)) return false;

      return !isEscapeTaken(target, {allow: COMPOSER_INPUT});
    };

    const act = (at: number) => {
      if (!latest.current.running) {
        disarm();

        return;
      }

      if (presses.press(at)) {
        disarm();
        latest.current.onStop();

        return;
      }

      setArmed(true);
      window.clearTimeout(hintTimer);
      hintTimer = window.setTimeout(disarm, DOUBLE_PRESS_MS);
    };

    // Looked at on the way down, before the key closes whatever is open.
    const onCapture = (e: KeyboardEvent) => {
      free = null;
      if (e.repeat && e.key === 'Escape') return;

      if (
        e.isComposing ||
        isShortcutsCaptureActive() ||
        !isShortcut('stop-agent', e) ||
        !isOurs(e)
      ) {
        disarm();

        return;
      }

      free = e;
    };

    // Other listeners on the window (a side question's card, a sidebar) may still take the key after this one, so
    // decide once they've all had it.
    const onBubble = (e: KeyboardEvent) => {
      if (free !== e) return;
      free = null;

      settleTimer = window.setTimeout(() => {
        if (e.defaultPrevented) disarm();
        else act(e.timeStamp);
      });
    };

    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onBubble);

    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onBubble);
      window.clearTimeout(hintTimer);
      window.clearTimeout(settleTimer);
    };
  }, [box, latest]);

  return armed && running;
}
