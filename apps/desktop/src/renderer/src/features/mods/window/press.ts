/**
 * Whether the user is pressing something right now: whether this runs while a real key or click is being handled. A
 * script can neither make one (`isTrusted`) nor use one later, from a timer or after waiting for something.
 */
const PRESSES = [
  'keydown',
  'pointerdown',
  'mousedown',
  'pointerup',
  'mouseup',
  'click',
] as const;

let press: Event | null = null;

const onPress = (e: Event) => {
  // A key held down is one press, however often it repeats.
  if (!e.isTrusted || (e as KeyboardEvent).repeat) return;
  press = e;
  // All of an event's listeners run in one task, so the next one is after it.
  setTimeout(() => {
    if (press === e) press = null;
  });
};

/** Called before any mod's script starts, so this hears of an event before the mod does. */
export function watchPresses(): void {
  for (const type of PRESSES) window.addEventListener(type, onPress, true);
}

export const isUserPressing = (): boolean => press !== null;
