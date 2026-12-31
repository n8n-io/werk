import type {WerkWindow} from '../../../../packages/protocol/src/host-api/window-mods';
import {STYLE} from './style';
import {createPalette} from './view';

declare const werk: WerkWindow;

const palette = createPalette(werk);
werk.ui.style(STYLE);

// Cmd+K. Pressed again while this one is open, it gives way to Werk's own, for threads, files and models.
werk.palette.replace(() => {
  if (!palette.isOpen()) return palette.open();
  const typed = palette.typed();
  // The keyboard goes back first, so Werk's palette returns it there too.
  palette.close();
  werk.palette.open(typed);
});

// A terminal keeps Cmd+K for clearing it, so this one opens it from there.
werk.keys.on('Cmd+Shift+K', () => {
  if (palette.isOpen()) palette.close();
  else palette.open();
});

werk.onStop(() => palette.stop());
