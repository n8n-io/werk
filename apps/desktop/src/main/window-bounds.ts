import {readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

import {app, type BrowserWindow, type Rectangle, screen} from 'electron';

const file = () => join(app.getPath('userData'), 'window-bounds.json');

/** A display may have been unplugged or its available space changed since the last launch. */
export function savedWindowBounds():
  | {bounds: Rectangle; maximized: boolean}
  | undefined {
  try {
    const {x, y, width, height, maximized} = JSON.parse(
      readFileSync(file(), 'utf8'),
    ) as Rectangle & {maximized?: boolean};

    if (
      ![x, y, width, height].every(Number.isSafeInteger) ||
      width <= 0 ||
      height <= 0
    )
      return;

    const area = screen.getDisplayMatching({x, y, width, height}).workArea;

    return {
      bounds: {
        x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
        y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
        width: Math.min(width, area.width),
        height: Math.min(height, area.height),
      },
      maximized: maximized === true,
    };
  } catch {
    // First launch or unreadable state: use the default window.
    return;
  }
}

export function rememberWindowBounds(win: BrowserWindow): void {
  let timer: NodeJS.Timeout | undefined;

  function save() {
    clearTimeout(timer);
    if (win.isDestroyed()) return;

    try {
      const state = {...win.getNormalBounds(), maximized: win.isMaximized()};
      writeFileSync(file(), JSON.stringify(state));
    } catch {
      // A read-only profile must not prevent closing the window.
    }
  }

  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(save, 250);
  }

  win.on('move', schedule);
  win.on('resize', schedule);
  win.on('close', save);
  win.on('closed', () => clearTimeout(timer));
}
