/** Lets other parts of the app read and write the message box that's on screen, wherever it's drawn. */

export interface ComposerAccess {
  text(): string;
  /** Writes at the cursor, as if pasted without its formatting. */
  insert(text: string): void;
}

const boxes = new Map<HTMLElement, ComposerAccess>();

/** Called by a message box for as long as it can be written in. */
export function registerComposer(
  el: HTMLElement,
  access: ComposerAccess,
): () => void {
  boxes.set(el, access);

  return () => {
    if (boxes.get(el) === access) boxes.delete(el);
  };
}

/** The one in the conversation on screen. */
const shown = (): ComposerAccess | undefined =>
  [...boxes].find(
    ([el]) =>
      el.closest('[data-pane-content="chat"]') &&
      !el.closest('[inert], [hidden]') &&
      el.getClientRects().length > 0,
  )?.[1];

export const composerText = (): string => shown()?.text() ?? '';

export function insertInComposer(text: string): boolean {
  const box = shown();
  if (!box) return false;
  if (text) box.insert(text);

  return true;
}
