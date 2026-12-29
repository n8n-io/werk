/** How long after the first press a second one still counts as pressing twice. */
export const DOUBLE_PRESS_MS = 1500;

export interface DoublePress {
  /** Marks a key going down whose press is recorded later, once it's known that nothing else took it. */
  begin(): number;
  /** Records the press `begin` marked; true when it's the second in time. One marked before a reset doesn't count. */
  press(now: number, mark: number): boolean;
  /** Forgets the first press and any still to be recorded, e.g. when another key came between. */
  reset(): void;
}

/** Tells a key pressed twice from two single presses. */
export function createDoublePress(windowMs = DOUBLE_PRESS_MS): DoublePress {
  let first: number | null = null;
  let resets = 0;

  return {
    begin: () => resets,
    press(now, mark) {
      if (mark !== resets) return false;

      if (first !== null && now - first <= windowMs) {
        first = null;

        return true;
      }

      first = now;

      return false;
    },
    reset() {
      first = null;
      resets += 1;
    },
  };
}
