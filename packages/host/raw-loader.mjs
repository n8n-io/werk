import module from 'node:module';

import {rawHooks} from './raw-hooks.mjs';

/** `node --import @n8n-werk/host/raw-loader`: lets Node load `?raw` imports the way Vite does (see raw-hooks.mjs). */
if (module.registerHooks) module.registerHooks(rawHooks);
else module.register('./raw-hooks.mjs', import.meta.url);
