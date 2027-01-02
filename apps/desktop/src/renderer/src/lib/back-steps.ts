/** The parts of the browser's history the steps are kept in. */
export interface HistoryPort {
  state: () => unknown;
  push: (state: unknown) => void;
  go: (delta: number) => void;
}

const DEPTH_KEY = 'loopMobileDepth';

/** How many steps deep a history entry is; entries the phone layout didn't add are the bottom. */
function depthOf(state: unknown): number {
  if (typeof state !== 'object' || state === null) return 0;
  const depth = (state as Record<string, unknown>)[DEPTH_KEY];

  return typeof depth === 'number' && depth > 0 ? depth : 0;
}

/**
 * Keeps one browser history entry per open layer of the phone layout (a screen, a page over it, a sheet), so the
 * system's Back closes exactly the one in front. Layers closed in the app take their entry with them.
 *
 * Each entry holds its own depth, so where the browser is never has to be guessed: moving through history is
 * asynchronous, and several steps can arrive as one event.
 */
export function createBackSteps(port: HistoryPort) {
  let at = depthOf(port.state());
  let wanted = at;
  // A move back was asked for and its event hasn't arrived; entries added meanwhile would land in the wrong place.
  let moving = false;

  const settle = () => {
    if (moving || at === wanted) return;

    if (at > wanted) {
      moving = true;
      port.go(wanted - at);

      return;
    }

    try {
      while (at < wanted) {
        port.push({[DEPTH_KEY]: at + 1});
        at += 1;
      }
    } catch {
      // Sandboxed previews may not allow adding entries. The app's own Back button still works there.
    }
  };

  return {
    /** Makes history match the number of layers open now. */
    sync(depth: number) {
      wanted = depth;
      settle();
    },
    /** Takes a popstate event. Answers how many layers should stay open when the user went back, or null. */
    popped(state: unknown): number | null {
      at = depthOf(state);

      if (moving) {
        moving = false;
        settle();

        return null;
      }

      if (at < wanted) {
        wanted = at;

        return at;
      }

      // Forward onto a layer that's no longer open: there's nothing to show for it.
      settle();

      return null;
    },
  };
}
