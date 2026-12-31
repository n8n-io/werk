/** How long Chromium counts a press as the user's (`navigator.userActivation.isActive`). */
const ACTIVATION_MS = 5_000;
/** How long a browser may take to say everywhere that opening a window used the press up. */
const USED_UP_MS = 500;

export interface GestureChecks {
  /** Electron's record of real presses in the frame, once each; null when it saw no input. Absent in a browser. */
  take?: () => Promise<boolean | null>;
  /** The browser says the user just pressed something in this window or a frame in it. */
  active: () => boolean;
  /** The frame has the keyboard, as it does once pressed. */
  focused: () => boolean;
  /** Milliseconds since the user pressed something in Werk's own page. */
  sinceOwnPress: () => number;
  /** Whether the activation may still be from a press that was used. */
  used: () => boolean;
  /** Notes the press as used, for as long as its activation may still show. */
  use: (ms: number) => void;
}

/**
 * Whether the user just pressed something in a mod's frame, without asking the frame. One press answers yes once.
 *
 * On desktop Electron's record settles it when it saw any input. It misses touch and screen readers, whose presses only
 * show as the browser's user activation. That one covers the whole window for 5 seconds, so there it counts only when
 * neither a press in Werk's own page nor one already used can be where it came from.
 *
 * In a browser there is only the activation, and opening a window uses it up. A frame that takes the focus right after
 * a press elsewhere in Werk can still open one link with it. Anything else (`opensWindow` false) leaves it on, and a
 * new press can't be told from the last one while it is.
 */
export async function userGesture(
  checks: GestureChecks,
  opensWindow = true,
): Promise<boolean> {
  const recorded = (await checks.take?.()) ?? null;
  if (recorded === false) return false;

  if (recorded === null) {
    if (!checks.active() || !checks.focused()) return false;
    if (checks.used()) return false;
    if (checks.take && checks.sinceOwnPress() < ACTIVATION_MS) return false;
  }

  checks.use(opensWindow && !checks.take ? USED_UP_MS : ACTIVATION_MS);

  return true;
}

// One each for the window, as the activation is.
let ownPressAt = -Infinity;
let usedUntil = -Infinity;

if (typeof window !== 'undefined') {
  const note = (event: Event) => {
    if (event.isTrusted) ownPressAt = performance.now();
  };

  for (const type of ['keydown', 'pointerdown', 'pointerup', 'click'])
    window.addEventListener(type, note, {capture: true, passive: true});
}

interface GestureApp {
  takeFrameGesture(nonce: string, upTo?: number): Promise<boolean | null>;
}

/** The last press Electron told of. It does so before the frame gets the press, so before any call the press makes. */
let lastPress = 0;

/** Keeps count of the presses for `frameCallGesture`, from before a frame can be pressed. */
export const watchFramePresses = (
  app: {onFramePress(fn: (press: number) => void): () => void} | undefined,
): (() => void) | undefined =>
  app?.onFramePress(press => {
    lastPress = press;
  });

const isActive = () => navigator.userActivation?.isActive ?? false;

const windowChecks = {
  sinceOwnPress: () => performance.now() - ownPressAt,
  used: () => performance.now() < usedUntil,
  use: (ms: number) => {
    usedUntil = performance.now() + ms;
  },
};

/**
 * `userGesture` for a link in a mounted frame, loaded with `nonce`; `app` is the desktop app, when this runs in it.
 */
export function frameGesture(
  app: GestureApp | undefined,
  frame: HTMLIFrameElement | null,
  nonce: string,
): Promise<boolean> {
  return userGesture({
    ...windowChecks,
    ...(app ? {take: () => app.takeFrameGesture(nonce)} : {}),
    active: isActive,
    focused: () => frame !== null && document.activeElement === frame,
  });
}

/**
 * The same for a call the frame makes into its mod, which may run something in the app later on: called as the call
 * arrives, and what it returns is asked then. Only a press from before the call counts, or a call made by itself could
 * use the next one.
 */
export function frameCallGesture(
  app: GestureApp | undefined,
  frame: HTMLIFrameElement | null,
  nonce: string,
): () => Promise<boolean> {
  const upTo = lastPress;
  const focused = () => frame !== null && document.activeElement === frame;
  const pressed = isActive() && focused();

  return () =>
    userGesture(
      {
        ...windowChecks,
        ...(app ? {take: () => app.takeFrameGesture(nonce, upTo)} : {}),
        active: () => pressed && isActive(),
        focused,
      },
      false,
    );
}
