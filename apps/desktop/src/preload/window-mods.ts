import {contextBridge, ipcRenderer, webFrame} from 'electron';

import {
  NO_WINDOW_MODS,
  PAGE_OPENS_CHANNEL,
  WINDOW_MODS_OFF_CHANNEL,
  WINDOW_MODS_RUN_CHANNEL,
  type WindowModBridge,
  type WindowModsOff,
  type WindowModsPreload,
} from '../shared/window-mods';
import {windowModKit} from './window-mod-kit';

/** Electron's own worlds and those of extensions come before. */
const FIRST_WORLD = 1001;
/** The kit finds what the app does for the mod under this name. It holds no more than `werk` does. */
const BRIDGE = 'werkBridge';

/**
 * What a mod's context may load: nothing but styles it writes itself and data it holds. That also keeps it from putting
 * a script into the page, which would run in the app's own context.
 */
const POLICY = [
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  'font-src data:',
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

/** Offers the page a way to run mods' scripts, each start in a context (an isolated world) of its own. */
export function exposeWindowMods(): void {
  ipcRenderer.send(WINDOW_MODS_RUN_CHANNEL, false);
  let nextWorld = FIRST_WORLD;
  // Main asks the system about Shift; the page may know sooner, and is all there is on Linux.
  let shiftHeld = false;

  const seen = (e: Event) => {
    shiftHeld = (e as KeyboardEvent | MouseEvent).shiftKey;
  };

  const EVENTS = ['keydown', 'keyup', 'mousemove', 'mousedown'];
  for (const type of EVENTS) addEventListener(type, seen, true);

  const api: WindowModsPreload = {
    off: () => {
      for (const type of EVENTS) removeEventListener(type, seen, true);
      if (new URLSearchParams(location.search).has(NO_WINDOW_MODS))
        return Promise.resolve('reload');

      return ipcRenderer.invoke(
        WINDOW_MODS_OFF_CHANNEL,
        shiftHeld,
      ) as Promise<WindowModsOff | null>;
    },
    opens: (url: string) => {
      ipcRenderer.sendSync(PAGE_OPENS_CHANNEL, url);
    },
    start: (code: string, bridge: WindowModBridge) => {
      ipcRenderer.sendSync(WINDOW_MODS_RUN_CHANNEL, true);
      const world = nextWorld++;
      const {id} = bridge.mod;

      webFrame.setIsolatedWorldInfo(world, {
        name: `mod:${id}`,
        securityOrigin: `werk-mod://${id}`,
        csp: POLICY,
      });

      contextBridge.exposeInIsolatedWorld(world, BRIDGE, bridge);

      // What a script throws goes to the kit. The promise only tells of a result that can't be taken over here.
      webFrame
        .executeJavaScriptInIsolatedWorld(world, [
          {code: `(${windowModKit.toString()})(${BRIDGE})`},
          {code, url: `werk-mod://${id}/window.js`},
          {code: `${BRIDGE}.started()`},
        ])
        .catch(() => {});
    },
  };

  contextBridge.exposeInMainWorld('n8nWerkWindowMods', api);
}
