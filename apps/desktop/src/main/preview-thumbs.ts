import {existsSync} from 'node:fs';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';

import {DESKTOP_HEIGHT} from '@n8n-werk/protocol/host-api/preview';
import {BrowserWindow} from 'electron';

/** How long a page gets to load, and then to settle (fonts, first data) before it's captured. */
const LOAD_TIMEOUT_MS = 15_000;
const SETTLE_MS = 1_500;
/** Thumbnails are shown small; this is wide enough to stay sharp on a Retina screen. */
const THUMB_WIDTH = 800;

const inFlight = new Map<string, Promise<Buffer | null>>();
/** One capture at a time, so a card with six pages doesn't open six offscreen windows at once. */
let queue: Promise<unknown> = Promise.resolve();

/**
 * A PNG of a preview page as it first renders, made once and kept at `cache`. Null when the page can't be captured;
 * the card then shows a placeholder, and the page still opens full size.
 */
export function pageThumbnail({
  url,
  cache,
  width,
}: {
  url: string;
  cache: string;
  width: number;
}): Promise<Buffer | null> {
  const running = inFlight.get(cache);
  if (running) return running;
  const job = (async () => {
    if (existsSync(cache)) return readFile(cache);
    const next = queue.then(() => capture(url, width));
    queue = next.catch(() => {});
    const png = await next;
    await mkdir(dirname(cache), {recursive: true});
    await writeFile(cache, png);

    return png;
  })()
    .catch((err: unknown) => {
      console.error(`Couldn't capture a thumbnail of ${url}:`, err);

      return null;
    })
    .finally(() => inFlight.delete(cache));

  inFlight.set(cache, job);

  return job;
}

async function capture(url: string, width: number): Promise<Buffer> {
  // An offscreen window with no preload and no Node: the page runs as it does in its frame, on its own origin, and
  // can't open windows or navigate anywhere else. Preview responses carry a CSP that keeps it off the network.
  const win = new BrowserWindow({
    show: false,
    focusable: false,
    width,
    height: DESKTOP_HEIGHT,
    useContentSize: true,
    webPreferences: {
      offscreen: true,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.webContents.setWindowOpenHandler(() => ({action: 'deny'}));
  win.webContents.on('will-navigate', e => e.preventDefault());

  try {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      win.loadURL(url),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('The page took too long to load.')),
          LOAD_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));

    await new Promise(r => setTimeout(r, SETTLE_MS));
    const image = await win.webContents.capturePage();
    const size = image.getSize();

    return (
      size.width > THUMB_WIDTH
        ? image.resize({width: THUMB_WIDTH, quality: 'best'})
        : image
    ).toPNG();
  } finally {
    win.destroy();
  }
}
