import type {N8nWerkApi} from '@n8n-werk/protocol/host-api/ipc';

import type {WindowModsPreload} from '../../shared/window-mods';

declare global {
  interface Window {
    n8nWerk: N8nWerkApi;
    /** @deprecated Use `window.n8nWerk`. */
    n8nLoop?: N8nWerkApi;
    /** Runs mods' scripts in the window; absent on the web. */
    n8nWerkWindowMods?: WindowModsPreload;
  }
}
