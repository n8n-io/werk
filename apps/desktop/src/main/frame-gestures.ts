import type {WebContents, WebFrameMain} from 'electron';

/** How long a press can still be claimed: long enough for a busy frame to answer it, short enough to be about it. */
const CLAIM_MS = 2_000;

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
  private last: {frame: Frame; at: number} | null = null;

  constructor(private readonly now: () => number = Date.now) {}

  watch(contents: WebContents): void {
    contents.on('before-mouse-event', (_e, mouse) => {
      if (mouse.type !== 'mouseUp') return;
      if (mouse.button === 'left' || mouse.button === 'middle')
        this.pressed(contents.focusedFrame);
    });

    contents.on('before-input-event', (_e, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat) return;
      if (input.key === 'Enter' || input.key === ' ')
        this.pressed(contents.focusedFrame);
    });

    // Sent after the events above, and only for the page's own input: a frame runs in a process of its own.
    contents.on('input-event', (_e, input) => {
      if (OWN_PRESS.has(input.type)) this.last = null;
    });
  }

  private pressed(frame: Frame | null): void {
    this.last = frame && {frame, at: this.now()};
  }

  /** Uses up the last press, if it was just made in the frame loaded with this nonce or in one inside it. */
  take(nonce: string): boolean {
    const last = this.last;
    if (!last || this.now() - last.at > CLAIM_MS) return false;

    for (let f: Frame | null = last.frame; f; f = f.parent) {
      if (nonceOf(f) !== nonce) continue;
      this.last = null;

      return true;
    }

    return false;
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
