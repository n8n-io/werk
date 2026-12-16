/**
 * What a host running in plain Node (`loop`, a server) can use in place of the desktop app's Electron features: image
 * resizing with sharp, and a Playwright browser for the browser tools and page checks.
 */
export {writeFileAtomic} from '@n8n-loop/core';
export {localSandboxes} from '@n8n-loop/sandbox';
export {memoryStorage} from '../data/memory-storage';
export {callTotals} from '../usage-ledger';
export {sharpImages} from './images';
export {
  PlaywrightBrowser,
  type PlaywrightBrowserOptions,
} from './playwright-browser';
export {
  browserHeadless,
  isRemote,
  nodeShell,
  type NodeShellOptions,
} from './shell';
