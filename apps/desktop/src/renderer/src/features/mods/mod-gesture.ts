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
  /** Milliseconds since a press in a frame last opened a link. */
  sinceUse: () => number;
  use: () => void;
}

/**
 * Whether the user just pressed something in a mod's frame, without asking the frame. One press answers yes once.
 *
 * On desktop Electron's record settles it when it saw any input. It misses touch and screen readers, whose presses only
 * show as the browser's user activation. That one covers the whole window for 5 seconds, so there it counts only when
 * neither a press in Werk's own page nor one already used can be where it came from.
 *
 * In a browser there is only the activation, and opening a window uses it up. A frame that takes the focus right after
 * a press elsewhere in Werk can still open one link with it.
 */
export async function userGesture(checks: GestureChecks): Promise<boolean> {
  const recorded = (await checks.take?.()) ?? null;
  if (recorded === false) return false;

  if (recorded === null) {
    if (!checks.active() || !checks.focused()) return false;
    if (checks.sinceUse() < (checks.take ? ACTIVATION_MS : USED_UP_MS))
      return false;
    if (checks.take && checks.sinceOwnPress() < ACTIVATION_MS) return false;
  }

  checks.use();

  return true;
}

// One each for the window, as the activation is.
let ownPressAt = -Infinity;
let usedAt = -Infinity;

if (typeof window !== 'undefined') {
  const note = (event: Event) => {
    if (event.isTrusted) ownPressAt = performance.now();
  };

  for (const type of ['keydown', 'pointerdown', 'pointerup', 'click'])
    window.addEventListener(type, note, {capture: true, passive: true});
}

/** `userGesture` for a mounted frame, loaded with `nonce`; `app` is the desktop app, when this runs in it. */
export function frameGesture(
  app: {takeFrameGesture(nonce: string): Promise<boolean | null>} | undefined,
  frame: HTMLIFrameElement | null,
  nonce: string,
): Promise<boolean> {
  return userGesture({
    ...(app ? {take: () => app.takeFrameGesture(nonce)} : {}),
    active: () => navigator.userActivation?.isActive ?? false,
    focused: () => frame !== null && document.activeElement === frame,
    sinceOwnPress: () => performance.now() - ownPressAt,
    sinceUse: () => performance.now() - usedAt,
    use: () => {
      usedAt = performance.now();
    },
  });
}
