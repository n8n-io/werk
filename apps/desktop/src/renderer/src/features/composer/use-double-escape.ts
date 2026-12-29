import {
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';

import {createDoublePress, DOUBLE_PRESS_MS} from '@/lib/double-press';
import {
  COMPOSER_INPUT,
  isEscapeTaken,
  isEscapeUsed,
  PANE_CONTENT,
} from '@/lib/focus';
import {useLatest} from '@/lib/hooks';
import {isShortcut} from '@/lib/shortcuts';
import {isShortcutsCaptureActive} from '@/lib/shortcuts-capture';
import {onKeyTaken} from '@/lib/taken-keys';

/**
 * Escape pressed twice stops the agent while it's working. Returns whether a second press would stop it now, for a
 * hint.
 */
export function useDoubleEscape({
  box,
  run,
  onStop,
}: {
  /** The composer's box: keys count only while it's on screen, and not from another pane. */
  box: RefObject<HTMLElement | null>;
  /** The run a double press stops, null while there's none. Both presses must fall in the same one. */
  run: string | null;
  onStop: () => void;
}): boolean {
  const [armed, setArmed] = useState(false);
  const latest = useLatest({run, onStop});
  const disarmNow = useRef<() => void>(undefined);

  // Another thread or turn in the same box: a press meant for the last one doesn't count for this one.
  useLayoutEffect(() => () => disarmNow.current?.(), [run]);

  useEffect(() => {
    const presses = createDoublePress();
    let hintTimer: number | undefined;
    // An Escape that nothing was open for when it was pressed.
    let free: KeyboardEvent | null = null;

    const disarm = () => {
      presses.reset();
      window.clearTimeout(hintTimer);
      setArmed(false);
    };

    disarmNow.current = disarm;

    const isOurs = (e: KeyboardEvent): boolean => {
      // A chat under a tool tab keeps its layout but is inert.
      if (
        !box.current?.getClientRects().length ||
        box.current.closest('[inert]')
      )
        return false;
      const target = e.target instanceof Element ? e.target : null;
      const from = target?.closest(PANE_CONTENT);
      if (from && from !== box.current.closest(PANE_CONTENT)) return false;

      return !isEscapeTaken(target, {allow: COMPOSER_INPUT});
    };

    const act = (at: number, mark: number) => {
      // Something came between the key and now.
      if (mark !== presses.begin()) return;

      if (latest.current.run === null) {
        disarm();

        return;
      }

      if (presses.press(at, mark)) {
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
      const mark = presses.begin();

      window.setTimeout(() => {
        if (isEscapeUsed(e)) disarm();
        else act(e.timeStamp, mark);
      });
    };

    window.addEventListener('keydown', onCapture, true);
    window.addEventListener('keydown', onBubble);
    window.addEventListener('pointerdown', disarm, true);
    const offKeyTaken = onKeyTaken(disarm);

    return () => {
      window.removeEventListener('keydown', onCapture, true);
      window.removeEventListener('keydown', onBubble);
      window.removeEventListener('pointerdown', disarm, true);
      offKeyTaken();
      disarm();
    };
  }, [box, latest]);

  return armed && run !== null;
}
