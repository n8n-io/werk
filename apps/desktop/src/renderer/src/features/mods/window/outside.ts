/**
 * With a mod's script in the window, main opens an address in the browser only when the page says it's its own doing
 * (`mayOpenOutside`). The app's own calls and the links the user clicks are announced here, out of a mod's reach.
 */
export function announceOpens(opens: (url: string) => void): void {
  const announce = (url: string | URL | undefined) => {
    try {
      if (url) opens(new URL(url, document.baseURI).href);
    } catch {
      // Not an address, so nothing opens.
    }
  };

  const open = window.open.bind(window);

  window.open = (url, target, features) => {
    announce(url);

    return open(url, target, features);
  };

  // The app presses links too, for a key. A mod's context has a prototype of its own, so its `click` stays as it was.
  const click = HTMLElement.prototype.click;

  HTMLElement.prototype.click = function (this: HTMLElement) {
    if (this instanceof HTMLAnchorElement) announce(this.href);
    click.call(this);
  };

  const onClick = (e: MouseEvent) => {
    const link = e.isTrusted && (e.target as Element | null)?.closest?.('a');
    if (link) announce(link.href);
  };

  // First, before the app may keep the event to itself. An address a mod then puts in its place isn't the one announced.
  window.addEventListener('click', onClick, true);
  window.addEventListener('auxclick', onClick, true);
}
