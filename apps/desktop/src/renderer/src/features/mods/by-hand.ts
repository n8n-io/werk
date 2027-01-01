import type {MouseEvent} from 'react';

/** Only the user's own press counts: a mod's script in the window can click too, and must not agree to anything. */
export const byHand = (fn: () => unknown) => (e: MouseEvent) => {
  if (e.nativeEvent.isTrusted) void fn();
};
