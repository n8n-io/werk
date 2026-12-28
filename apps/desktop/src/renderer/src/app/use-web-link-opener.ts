import {useCallback} from 'react';

import {
  openInSystemBrowser,
  type OpenWebLink,
  webLinkTarget,
} from '@/lib/web-links';

/** The one way a web link the user activates opens, whether it's in the chat, a card or a mod. */
export function useWebLinkOpener({
  canOpenTab,
  modPageOpen,
  leavePage,
  openTab,
}: {
  /** Whether there's a built-in browser and a thread for its tab. */
  canOpenTab: boolean;
  /** Whether a mod's own page covers the thread, where the tab opens. */
  modPageOpen: boolean;
  leavePage: () => void;
  openTab: (url: string, side: boolean) => Promise<void>;
}): OpenWebLink {
  return useCallback(
    (url, options) => {
      const target = webLinkTarget(canOpenTab, options);
      if (target === 'system') return openInSystemBrowser(url);
      if (modPageOpen) leavePage();
      void openTab(url, target === 'side');
    },
    [canOpenTab, modPageOpen, leavePage, openTab],
  );
}
