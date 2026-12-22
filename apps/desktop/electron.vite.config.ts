import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {defineConfig} from 'electron-vite';

const root = path.dirname(fileURLToPath(import.meta.url));
const appVersion = (
  JSON.parse(readFileSync(path.resolve(root, 'package.json'), 'utf8')) as {
    version?: string;
  }
).version;

const isReleaseBuild =
  process.env.N8N_WERK_RELEASE_BUILD === '1' ||
  process.env.N8N_LOOP_RELEASE_BUILD === '1';

// Workspace packages ship TypeScript source, so they must be bundled rather than required at runtime. More generally,
// only package.json `dependencies` stay external and get copied into the installer, so that list is kept to native
// modules (node-pty); everything else is a devDependency and bundled, which keeps the installed app small.
const bundled = [
  '@n8n-werk/core',
  '@n8n-werk/host',
  '@n8n-werk/mcp',
  '@n8n-werk/protocol',
  '@n8n-werk/sandbox',
  '@n8n-werk/telemetry',
  'posthog-node',
];

export default defineConfig({
  main: {
    define: {
      __RELEASE_BUILD__: JSON.stringify(isReleaseBuild),
    },
    // Minified: main parses its whole bundle before the window can open, so a smaller one is a faster start.
    // (V8 bytecode via `bytecode: true` fails on core's arrow-function class fields.)
    build: {
      externalizeDeps: {exclude: bundled},
      minify: true,
      sourcemap: true,
      rollupOptions: {
        // `pg` is pulled in transitively via `@n8n-werk/host` (used only by the cloud server) and has an
        // optional `pg-native` require that breaks CJS bundling when left unresolved.
        external: ['pg-native'],
        input: {
          index: path.resolve(root, 'src/main/index.ts'),
          // The local server, run as a utility process when the `server` flag is on (src/server/index.ts).
          server: path.resolve(root, 'src/server/index.ts'),
          // The folder watcher's thread, which the host starts from a file of its own (packages/host/src/dir-watch.ts).
          'dir-watch-thread': path.resolve(
            root,
            '../../packages/host/src/dir-watch-thread.ts',
          ),
        },
      },
    },
  },
  // The preload runs sandboxed, where `require` only reaches Electron's own modules, so bundle everything.
  preload: {
    build: {externalizeDeps: false, minify: true},
  },
  renderer: {
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __RELEASE_BUILD__: JSON.stringify(isReleaseBuild),
    },
    // electron-vite doesn't minify by default; the renderer parses all of its code at startup, so smaller is cheaper.
    build: {
      minify: true,
      sourcemap: true,
      rollupOptions: {
        input: {
          index: path.resolve(root, 'src/renderer/index.html'),
          // The find bar's own page, laid over the window by main (main/find.ts).
          find: path.resolve(root, 'src/renderer/find.html'),
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(root, 'src/renderer/src'),
      },
    },
    plugins: [react(), tailwindcss()],
  },
});
