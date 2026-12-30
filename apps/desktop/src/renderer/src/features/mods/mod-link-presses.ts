/** Long enough for a mod's own click handler to come back through its host. */
const SAME_PRESS_MS = 2_000;

/**
 * Links pressed in mods, so that one press opens one page. A link's click handler may open the address itself
 * (`openBrowserTab`, or an RPC that calls `ctx.ui.openExternal`) without preventing the click. The link wins: it goes
 * where the user chose, and the mod's own request for the same address is dropped.
 */
export class ModLinkPresses {
  private readonly pressed = new Map<
    string,
    {opened: Promise<boolean>; at: number}
  >();

  constructor(private readonly now: () => number = Date.now) {}

  /** Notes a press before it's known whether it opens (`opened`), as the mod's own request may come meanwhile. */
  add(modId: string, url: string, opened: Promise<boolean>): void {
    for (const [key, {at}] of this.pressed)
      if (this.now() - at > SAME_PRESS_MS) this.pressed.delete(key);
    this.pressed.set(keyOf(modId, url), {opened, at: this.now()});
  }

  /** Whether a press just opened this address, so the mod's own request for it shouldn't. Counts once per press. */
  async take(modId: string, url: string): Promise<boolean> {
    const key = keyOf(modId, url);
    const press = this.pressed.get(key);
    if (!press || this.now() - press.at > SAME_PRESS_MS) return false;
    this.pressed.delete(key);

    return press.opened;
  }
}

const keyOf = (modId: string, url: string) => JSON.stringify([modId, url]);

/** The app's: a press in a mod's frame and what its host asks for arrive in different places. */
export const modLinkPresses = new ModLinkPresses();
