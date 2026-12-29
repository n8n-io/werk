import type {PageInspector} from '@n8n-werk/host';
import {DESKTOP_HEIGHT} from '@n8n-werk/protocol/host-api/preview';
import {BrowserWindow} from 'electron';

/** Longest a check may take; past it the page is shown unchecked. */
const TIMEOUT_MS = 15_000;
/** Extended budget when a live mod RPC bridge is running during `werk_mods check`. */
const MOD_CHECK_TIMEOUT_MS = 25_000;
const MOD_CHECK_RPC_PREFIX = '__WERK_CHECK_RPC__';

/** Max width (in px) for the screenshot returned to the agent, so multi-page previews stay light. */
const CAPTURE_WIDTH = 960;

// Serialize offscreen BrowserWindow inspections (1 at a time) so concurrent threads
// don't spin up multiple Chromium offscreen renderers simultaneously.
let inspectQueue: Promise<unknown> = Promise.resolve();

/**
 * Draws a page in a window the user never sees and runs the kit's check in it. The page is sandboxed like in the
 * chat: no node, no network beyond the preview scheme.
 */
export const inspectPage: PageInspector = args => {
  const run = inspectQueue.then(
    () => runInspectPage(args),
    () => runInspectPage(args),
  );

  inspectQueue = run.then(
    () => undefined,
    () => undefined,
  );

  return run;
};

const runInspectPage: PageInspector = async ({
  url,
  width,
  script,
  capture,
  modRpcBridge,
}) => {
  const win = new BrowserWindow({
    show: false,
    focusable: false,
    width,
    height: DESKTOP_HEIGHT,
    useContentSize: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      offscreen: true,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  win.webContents.on('will-navigate', e => e.preventDefault());

  if (modRpcBridge) {
    win.webContents.on('console-message', (_event, _level, message) => {
      if (!message.startsWith(MOD_CHECK_RPC_PREFIX)) return;

      void (async () => {
        let req: {
          nonce?: string;
          reqId?: number;
          method?: string;
          payload?: unknown;
        };

        try {
          const parsed = JSON.parse(
            message.slice(MOD_CHECK_RPC_PREFIX.length),
          ) as unknown;

          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return;
          }

          req = parsed as {
            nonce?: string;
            reqId?: number;
            method?: string;
            payload?: unknown;
          };
        } catch {
          return;
        }

        let reply: {ok: boolean; value?: unknown; error?: string};

        try {
          const res = await fetch(modRpcBridge.url, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              authorization: `Bearer ${modRpcBridge.token}`,
            },
            body: JSON.stringify({method: req.method, payload: req.payload}),
          });

          reply = (await res.json()) as {
            ok: boolean;
            value?: unknown;
            error?: string;
          };
        } catch (err) {
          reply = {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
          };
        }

        if (win.isDestroyed()) return;

        const msg = JSON.stringify({
          __loopModNonce: req.nonce ?? '',
          type: 'rpc-res',
          reqId: req.reqId,
          ok: Boolean(reply.ok),
          value: reply.value,
          error: reply.error,
        });

        await win.webContents
          .executeJavaScript(`window.postMessage(${msg}, '*');`)
          .catch(() => {});
      })();
    });
  }

  const timeoutMs = modRpcBridge ? MOD_CHECK_TIMEOUT_MS : TIMEOUT_MS;
  const timer = new Promise<null>(resolve =>
    setTimeout(() => resolve(null), timeoutMs),
  );

  try {
    return await Promise.race([
      (async () => {
        await win.loadURL(url);
        const result = (await win.webContents.executeJavaScript(script)) as {
          errors?: unknown;
          issues?: unknown;
          text?: unknown;
          stepResults?: unknown;
        };

        let screenshot: Uint8Array | undefined;

        if (capture) {
          const image = await win.webContents.capturePage().catch(() => null);

          if (image && !image.isEmpty()) {
            const size = image.getSize();
            const resized =
              size.width > CAPTURE_WIDTH
                ? image.resize({width: CAPTURE_WIDTH, quality: 'good'})
                : image;

            screenshot = new Uint8Array(resized.toPNG());
          }
        }

        const list = (v: unknown) =>
          Array.isArray(v) ? v.map(String).slice(0, 10) : [];

        return {
          errors: list(result?.errors),
          issues: list(result?.issues),
          ...(typeof result?.text === 'string' && {text: result.text}),
          ...(Array.isArray(result?.stepResults) && result.stepResults.length
            ? {stepResults: result.stepResults.map(String).slice(0, 20)}
            : {}),
          ...(screenshot && {screenshot}),
        };
      })(),
      timer,
    ]);
  } catch {
    return null;
  } finally {
    win.destroy();
  }
};
