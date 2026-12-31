import type {WebContents, WebFrameMain} from 'electron';

/** How long a press can still be claimed: long enough for a busy frame to answer it, short enough to be about it. */
const CLAIM_MS = 2_000;
/** Longer than Chromium counts input as the user's activation (5 seconds, from a little after it's seen here). */
const ACTIVATION_MS = 6_000;

/** Keys Chromium doesn't count as an activation. Screen readers press some of them to activate a link. */
const INERT_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'CapsLock',
  'Escape',
]);

/** Input the app's own page got. Anything else went to a frame inside it. */
const OWN_PRESS = new Set([
  'mouseDown',
  'mouseUp',
  'rawKeyDown',
  'keyDown',
  'touchStart',
  'touchEnd',
  'gestureTap',
]);

type Frame = Pick<WebFrameMain, 'url' | 'parent'>;

/**
 * The last click or Enter/Space the user made inside an embedded frame, as Electron saw it on its way there. Code in
 * the frame can neither cause one nor see this, so it tells a link the user clicked from one the frame's script did.
 *
 * It proves that the user just pressed something in that frame, once per press. It can't prove what they pressed: a
 * frame draws its own content, so it can answer a press on anything with a link, like any web page can.
 */
export class FrameGestures {
  private last: {frame: Frame; at: number; press: number} | null = null;
  private presses = 0;
  /** When any input that Chromium may count as an activation was last seen, in a frame or not. */
  private seenAt = -Infinity;

  /** `onPress` is told the number of each press, before the frame gets it. */
  constructor(
    private readonly onPress: (press: number) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  watch(contents: WebContents): void {
    contents.on('before-mouse-event', (_e, mouse) => {
      if (mouse.type !== 'mouseDown' && mouse.type !== 'mouseUp') return;
      this.seenAt = this.now();
      if (mouse.type !== 'mouseUp') return;
      if (mouse.button === 'left' || mouse.button === 'middle')
        this.pressed(contents.focusedFrame);
    });

    contents.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown' || INERT_KEYS.has(input.key)) return;
      this.seenAt = this.now();
      if (input.isAutoRepeat) return;
      if (input.key === 'Enter' || input.key === ' ')
        this.pressed(contents.focusedFrame);
    });

    // Sent after the events above, and only for the page's own input: a frame runs in a process of its own.
    contents.on('input-event', (_e, input) => {
      if (OWN_PRESS.has(input.type)) this.last = null;
    });
  }

  private pressed(frame: Frame | null): void {
    const press = ++this.presses;
    this.last = frame && {frame, at: this.now(), press};
    this.onPress(press);
  }

  /**
   * Uses up the last press, if it was just made in the frame loaded with this nonce or in one inside it. False when
   * there is none to use though input was seen lately: typing, a button still held down, a press already used. Null
   * when no input was seen, so an activation the browser reports is from what Electron doesn't show: touch or a
   * screen reader.
   *
   * What the frame asked for when press `upTo` was the last one made can't use a later one, which stays for its own.
   */
  take(nonce: string, upTo = Infinity): boolean | null {
    const last = this.last;

    if (last && this.now() - last.at <= CLAIM_MS && last.press <= upTo)
      for (let f: Frame | null = last.frame; f; f = f.parent) {
        if (nonceOf(f) !== nonce) continue;
        this.last = null;

        return true;
      }

    return this.now() - this.seenAt < ACTIVATION_MS ? false : null;
  }
}

function nonceOf(frame: Frame): string | null {
  try {
    return new URL(frame.url).searchParams.get('nonce');
  } catch {
    // The frame is gone, or hasn't loaded a page.
    return null;
  }
}
