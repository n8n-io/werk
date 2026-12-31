// Makes window.js from src/, with the esbuild the repository already has (tsx depends on it), and formats it as the
// repository does, so that committing it doesn't change it.
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const {buildSync} = createRequire(require.resolve('tsx/package.json'))(
  'esbuild',
);

const here = fileURLToPath(new URL('.', import.meta.url));

buildSync({
  absWorkingDir: here,
  entryPoints: ['src/main.ts'],
  outfile: 'window.js',
  bundle: true,
  format: 'iife',
  target: 'chrome130',
  charset: 'utf8',
  banner: {
    js: '/* oxlint-disable */\n// Made by build.mjs from src/. Do not edit.\n// Colours from https://github.com/sudoish/pi-themes (MIT, Copyright (c) 2026 Thiago Pacheco).',
  },
});

const oxfmt = require.resolve('oxfmt/package.json');
execFileSync(
  process.execPath,
  [join(dirname(oxfmt), require(oxfmt).bin.oxfmt), 'window.js'],
  {cwd: here},
);
