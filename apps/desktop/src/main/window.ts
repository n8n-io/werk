import {existsSync, statSync} from 'node:fs';
import {extname, join} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

import type {Pushes} from '@n8n-loop/protocol/host-api/ipc';
import {pushChannels} from '@n8n-loop/protocol/host-api/ipc-channels';
import {PREVIEW_SCHEME} from '@n8n-loop/protocol/host-api/preview';
import {
  BrowserWindow,
  clipboard,
  type IpcMainInvokeEvent,
  Menu,
  type MenuItemConstructorOptions,
  shell,
} from 'electron';

import {windowKeyPush, windowMouseNav, windowTabKey} from './window-keys';

/**
 * The mascot app icon, rendered from resources/icon.svg. Resolved from the built main folder:
 * out/main/ for `dev` and `start`, .stable/out/main/ for `stable`.
 */
export const APP_ICON =
  [
    join(__dirname, '../../resources/icon.png'),
    join(__dirname, '../../../resources/icon.png'),
  ].find(p => existsSync(p)) ?? join(__dirname, '../../resources/icon.png');

/** The preload every page of the app's own renderer gets. */
export const PRELOAD = join(__dirname, '../preload/index.js');

/** Loads one of the renderer's pages: from the dev server in a dev build, from the built files otherwise. */
export function loadRendererPage(
  contents: Electron.WebContents,
  page: 'index.html' | 'find.html',
): void {
  if (process.env.ELECTRON_RENDERER_URL)
    void contents.loadURL(
      new URL(page, `${process.env.ELECTRON_RENDERER_URL}/`).href,
    );
  else void contents.loadFile(join(__dirname, '../renderer', page));
}

/** Whether a URL is one of the renderer's own pages. */
export function isRendererUrl(url: string): boolean {
  if (process.env.ELECTRON_RENDERER_URL)
    return url.startsWith(process.env.ELECTRON_RENDERER_URL);

  return url.startsWith(pathToFileURL(join(__dirname, '../renderer/')).href);
}

/** Permissions Loop's own renderer pages may request. Everything else (and any other origin) is denied. */
const RENDERER_PERMISSIONS = new Set([
  'clipboard-sanitized-write',
  'clipboard-read',
  'fullscreen',
  'media',
]);

/** Whether a permission request on the main window's session should be granted. */
export function allowRendererPermission(
  permission: string,
  requestingUrl: string,
): boolean {
  return RENDERER_PERMISSIONS.has(permission) && isRendererUrl(requestingUrl);
}

/** Local files a link may open: ones that only get viewed. Scripts, apps and anything executable stay blocked. */
const VIEWABLE = new Set(
  '.html .htm .pdf .png .jpg .jpeg .gif .webp .svg .txt .md .csv .json'.split(
    ' ',
  ),
);

/** Opens a file:// link in its default app when it names an existing, viewable file; otherwise does nothing. */
function openViewableFile(url: string): void {
  let path: string;

  try {
    path = fileURLToPath(url);
  } catch {
    return;
  }

  if (!VIEWABLE.has(extname(path).toLowerCase())) return;
  if (!statSync(path, {throwIfNoEntry: false})?.isFile()) return;
  void shell.openPath(path);
}

/** Chromium's built-in PDF viewer, which a frame showing a PDF attachment navigates into. */
const PDF_VIEWER = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/';

/** Whether a frame is Chromium's PDF viewer or inside it (the PDF itself sits in a frame of the viewer's). */
function inPdfViewer(frame: Electron.WebFrameMain | null): boolean {
  for (let f = frame; f; f = f.parent)
    if (f.url.startsWith(PDF_VIEWER)) return true;

  return false;
}

/** The app's single window, and the only page allowed to talk to the main process. */
export class MainWindow {
  private win: BrowserWindow | null = null;

  /** `preloadArgs` reach the page's preload as `process.argv`, e.g. that the host runs in the local server. */
  constructor(private readonly preloadArgs: string[] = []) {}
  /** Called whenever the window comes to the front (true) or goes to the back or closes (false). */
  onFocusChange: ((focused: boolean) => void) | null = null;
  /** The window closed, whichever one the app has opened. */
  onClosed: (() => void) | null = null;

  get browserWindow(): BrowserWindow | null {
    return this.win;
  }

  /** Whether the window is at the front now, for a host that starts after it last changed. */
  get focused(): boolean {
    return !!this.win && !this.win.isDestroyed() && this.win.isFocused();
  }

  /** On macOS the window may have been closed while the app kept running. */
  show(): void {
    if (!this.win) this.open();
    if (this.win?.isMinimized()) this.win.restore();
    this.win?.show();
    this.win?.focus();
  }

  open(): void {
    // In dev, watch-mode restarts would steal focus on every main/core change, so the window opens in the background.
    const isDev = Boolean(process.env.ELECTRON_RENDERER_URL);
    // Hidden until the page has painted, so the user never sees an empty glass frame.
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 820,
      minWidth: 800,
      minHeight: 480,
      title: 'n8n Loop',
      // macOS gets a glass shell: native vibrancy behind a transparent page, with the floor tinted in CSS (base.css).
      // EXPERIMENT: glass shell off, to test whether the transparent window costs text its font smoothing.
      ...(process.platform === 'darwin' && process.env.LOOP_GLASS === '1'
        ? {
            vibrancy: 'under-window' as const,
            visualEffectState: 'followWindow' as const,
            backgroundColor: '#00000000',
          }
        : {backgroundColor: '#ece9e2'}),
      // macOS takes its icon from the dock instead (see index.ts).
      ...(process.platform !== 'darwin' && existsSync(APP_ICON)
        ? {icon: APP_ICON}
        : {}),
      // The window controls sit centred in the renderer's 40px top bar (see window-bar.tsx).
      titleBarStyle: process.platform === 'darwin' ? 'hidden' : 'default',
      ...(process.platform === 'darwin'
        ? {trafficLightPosition: {x: 16, y: 13}}
        : {}),
      webPreferences: {
        preload: PRELOAD,
        additionalArguments: this.preloadArgs,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });

    // Only Loop's main page may use clipboard, fullscreen and voice control, not embedded previews or subframes.
    win.webContents.session.setPermissionRequestHandler(
      (webContents, permission, callback, details) =>
        callback(
          webContents === this.win?.webContents &&
            details.isMainFrame &&
            allowRendererPermission(permission, details.requestingUrl),
        ),
    );

    // Web links not handled by the renderer open in the system browser.
    win.webContents.setWindowOpenHandler(({url}) => {
      if (/^https?:\/\//.test(url)) void shell.openExternal(url);
      else if (url.startsWith('file:')) openViewableFile(url);

      return {action: 'deny'};
    });

    win.webContents.on('will-navigate', e => e.preventDefault());
    // Component previews run agent-written code in frames; they may only show their own page (or a PDF's viewer).
    win.webContents.on('will-frame-navigate', e => {
      if (
        !e.isMainFrame &&
        !e.url.startsWith(`${PREVIEW_SCHEME}:`) &&
        !e.url.startsWith(PDF_VIEWER) &&
        !e.url.startsWith('about:')
      )
        e.preventDefault();
    });

    // A focused PDF keeps its keys and runs none of our script, so its Escape never reaches the app; pass it on.
    win.webContents.on('before-input-event', (e, input) => {
      if (
        input.type === 'keyDown' &&
        input.key === 'Escape' &&
        inPdfViewer(win.webContents.focusedFrame)
      )
        this.push('frameEscape', null);
      this.takeWindowKeys(e, input);
    });

    // Mouse Back and Forward step through Loop's visit history like the title-bar arrows. Attached only to the app's
    // own page so an embedded browser tab's native WebContentsView keeps its own page navigation; taking it in main
    // also catches clicks inside preview and PDF frames whose DOM events stay inside their frame.
    win.webContents.on('before-mouse-event', (e, mouse) => {
      const direction = windowMouseNav(mouse);
      if (!direction) return;
      e.preventDefault();
      if (mouse.type !== 'mouseUp') return;
      if (!win.webContents.isFocused()) this.focusPage();
      this.push('navHistory', direction);
    });

    // Native default context menu whenever the renderer didn't open a custom one (e.g. LinkMenu, FileLink, sidebar).
    win.webContents.on('context-menu', (_e, params) => {
      const items: MenuItemConstructorOptions[] = [];

      if (params.isEditable) {
        if (params.misspelledWord && params.dictionarySuggestions.length > 0) {
          for (const suggestion of params.dictionarySuggestions.slice(0, 5))
            items.push({
              label: suggestion,
              click: () => win.webContents.replaceMisspelling(suggestion),
            });

          items.push({type: 'separator'});
        }

        items.push(
          {role: 'undo', enabled: params.editFlags.canUndo},
          {role: 'redo', enabled: params.editFlags.canRedo},
          {type: 'separator'},
          {role: 'cut', enabled: params.editFlags.canCut},
          {role: 'copy', enabled: params.editFlags.canCopy},
          {role: 'paste', enabled: params.editFlags.canPaste},
          {role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste},
          {role: 'selectAll', enabled: params.editFlags.canSelectAll},
        );
      } else {
        if (params.selectionText.length > 0)
          items.push({role: 'copy', enabled: params.editFlags.canCopy});

        if (params.linkURL)
          items.push({
            label: 'Copy Link',
            click: () => clipboard.writeText(params.linkURL),
          });

        if (params.selectionText.length > 0)
          items.push({
            role: 'selectAll',
            enabled: params.editFlags.canSelectAll,
          });
      }

      if (isDev) {
        if (items.length > 0) items.push({type: 'separator'});
        items.push({
          label: 'Inspect Element',
          click: () => win.webContents.inspectElement(params.x, params.y),
        });
      }

      if (items.length > 0) Menu.buildFromTemplate(items).popup({window: win});
    });

    if (process.env.ELECTRON_RENDERER_URL)
      void win.loadURL(process.env.ELECTRON_RENDERER_URL);
    else loadRendererPage(win.webContents, 'index.html');

    win.once('ready-to-show', () => (isDev ? win.showInactive() : win.show()));

    win.on('focus', () => this.onFocusChange?.(true));
    win.on('blur', () => this.onFocusChange?.(false));
    win.on('enter-full-screen', () => this.push('fullscreenChanged', true));
    win.on('leave-full-screen', () => this.push('fullscreenChanged', false));
    win.on('closed', () => {
      this.win = null;
      this.onFocusChange?.(false);
      this.onClosed?.();
    });

    this.win = win;
  }

  /**
   * Cmd+W, Cmd+N, Cmd+T and Cmd+, (Ctrl+ elsewhere) go to the app's page instead of the menu, which would close the
   * window: the page closes a tab, starts a thread, opens a tab or opens Settings. Taken here, in main, because a
   * focused frame or browser tab keeps its keys from the page. True when the key was one of them.
   */
  takeWindowKeys(e: Electron.Event, input: Electron.Input): boolean {
    const push = windowKeyPush(input, process.platform);

    if (push) {
      e.preventDefault();
      if (!input.isAutoRepeat) this.push(push, null);

      return true;
    }

    const tab = windowTabKey(input, process.platform);
    if (!tab) return false;
    e.preventDefault();
    if (!input.isAutoRepeat) this.push('tabKey', tab);

    return true;
  }

  /** Gives the keyboard to the app's own page, from a browser tab's page drawn over it. */
  focusPage(): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.focus();
  }

  push<K extends keyof Pushes>(name: K, payload: Pushes[K]): void {
    if (this.win && !this.win.isDestroyed())
      this.win.webContents.send(pushChannels[name], payload);
  }

  /** Several session events in one message; the preload hands them to `onEvent` listeners one at a time. */
  pushEvents(events: Pushes['event'][]): void {
    if (this.win && !this.win.isDestroyed())
      this.win.webContents.send(pushChannels.event, events);
  }

  /** Whether an IPC call comes from the app's own page, not from a frame or page that got loaded some other way. */
  isTrustedSender = (e: IpcMainInvokeEvent): boolean => {
    const url = e.senderFrame?.url;
    if (!url || e.senderFrame !== this.win?.webContents.mainFrame) return false;

    return isRendererUrl(url);
  };
}
