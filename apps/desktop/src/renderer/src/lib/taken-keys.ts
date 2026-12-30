const listeners = new Set<() => void>();

/** Calls `listener` for each key taken before the page's other key listeners could see it. Returns how to stop. */
export function onKeyTaken(listener: () => void): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/** Says a key was taken that way, for what counts on seeing every key. */
export function announceKeyTaken(): void {
  for (const listener of listeners) listener();
}
