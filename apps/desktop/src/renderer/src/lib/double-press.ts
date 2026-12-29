/** How long after the first press a second one still counts as pressing twice. */
export const DOUBLE_PRESS_MS = 1500;

export interface DoublePress {
  /** Records a press; true when it's the second in time. */
  press(now: number): boolean;
  /** Forgets the first press, e.g. when another key came between. */
  reset(): void;
}

/** Tells a key pressed twice from two single presses. */
export function createDoublePress(windowMs = DOUBLE_PRESS_MS): DoublePress {
  let first: number | null = null;

  return {
    press(now) {
      if (first !== null && now - first <= windowMs) {
        first = null;

        return true;
      }

      first = now;

      return false;
    },
    reset() {
      first = null;
    },
  };
}
