import {
  parseScratchpadDeepLink,
  type ScratchpadLinkTarget,
} from '@n8n-werk/protocol';
import type {App} from 'electron';

// Hold the latest valid deep link until the renderer mounts and claims it, including on cold start.
let pending: ScratchpadLinkTarget | undefined;

export function takePendingScratchpadLink(): ScratchpadLinkTarget | null {
  const target = pending;
  pending = undefined;

  return target ?? null;
}

/** macOS delivers open-url before ready. Windows and Linux launch another copy with the URL in argv. */
export function registerScratchpadLinks(
  app: App,
  argv: string[],
  onOpen: (target: ScratchpadLinkTarget) => void,
): void {
  const receive = (args: string[]) => {
    for (const arg of args) {
      const target = parseScratchpadDeepLink(arg);

      if (target) {
        pending = target;
        onOpen(target);

        return;
      }
    }
  };

  app.on('open-url', (event, url) => {
    const target = parseScratchpadDeepLink(url);
    if (!target) return;
    event.preventDefault();
    pending = target;
    onOpen(target);
  });

  app.on('second-instance', (_event, args) => receive(args));
  receive(argv);
}
