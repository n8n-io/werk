/** How long after a call into a mod comes back its press is still known: what it asked may arrive just behind. */
const GRACE_MS = 10_000;

/**
 * The presses of the user's that mods are handling in this window. A mod's `ctx.app.run` reaches every window, and only
 * the one that made the press answers it.
 */
export class ModPresses {
  private readonly open = new Map<string, () => Promise<boolean>>();

  constructor(private readonly graceMs = GRACE_MS) {}

  /**
   * Makes a call into a mod as the user's press. A press in a mod's frame isn't heard by this window, so `check` says
   * whether there really was one: it's asked only if the mod goes on to run something, and once.
   */
  async during<T>(
    call: (press: string) => Promise<T>,
    check?: () => Promise<boolean>,
  ): Promise<T> {
    const press = Array.from(crypto.getRandomValues(new Uint8Array(16)), b =>
      b.toString(16).padStart(2, '0'),
    ).join('');

    let verdict: Promise<boolean> | undefined;
    this.open.set(
      press,
      () =>
        (verdict ??= check
          ? check().catch(() => false)
          : Promise.resolve(true)),
    );

    try {
      return await call(press);
    } finally {
      setTimeout(() => this.open.delete(press), this.graceMs);
    }
  }

  /** Whether that press was one of the user's; undefined when this window didn't make it. */
  pressed(press: string): Promise<boolean> | undefined {
    return this.open.get(press)?.();
  }
}

export const modPresses = new ModPresses();
