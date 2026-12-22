import {type RefObject, useEffect, useRef} from 'react';

import {host} from '@/lib/host';
import {flash} from '@/lib/motion';

/** A message, for matching the same one as one conversation sent it and as the other got it. */
const gist = (text: string): string =>
  text.replace(/\s+/g, ' ').trim().slice(0, 120);

const REVEAL = 'transcript:reveal';
/** A message to bring into view once the other conversation opens, and when it was asked for. */
let pending: {gist: string; at: number; from: Element} | undefined;

/**
 * Opens another conversation at the same message there, flashed, rather than at its foot: between bots, and between
 * a thread that messaged another and the one it messaged.
 */
export function revealIn(threadId: string, text: string, from: Element): void {
  pending = {gist: gist(text), at: Date.now(), from};
  void host.openThread(threadId);
  // Its conversation may be open already, kept behind this one.
  window.dispatchEvent(new Event(REVEAL));
}

/**
 * Marks an element as the place `text` sits in this conversation, so a `revealIn` from the other one lands on it: it
 * scrolls into view and flashes when it is the message asked for, after the transcript's own scroll to its foot.
 */
export function useRevealTarget<T extends HTMLElement = HTMLDivElement>(
  text: string | undefined,
): RefObject<T | null> {
  const ref = useRef<T>(null);

  useEffect(() => {
    if (!text) return;
    const mine = gist(text);
    let timer: ReturnType<typeof setTimeout> | undefined;

    const check = (): void => {
      if (!pending || Date.now() - pending.at > 5000) return;
      // The line the click came from has the same words; it isn't where to go.
      if (ref.current?.contains(pending.from)) return;
      if (!pending.gist.startsWith(mine) && !mine.startsWith(pending.gist))
        return;
      pending = undefined;
      timer = setTimeout(() => ref.current && flash(ref.current), 250);
    };

    check();
    window.addEventListener(REVEAL, check);

    return () => {
      window.removeEventListener(REVEAL, check);
      clearTimeout(timer);
    };
  }, [text]);

  return ref;
}
